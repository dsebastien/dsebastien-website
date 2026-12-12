import { existsSync, readFileSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { changedFiles, selectSpecs, workingTree } from './affected-specs.ts'
import { splitArguments } from './test.ts'

// Runs specs on Linux, inside WSL, from a Windows machine. The specs run in a
// clone in the Linux home of WSL (its own disk, not a Windows drive, which is
// slow), synced to the state of this worktree: its commit, and the changes
// that are not committed yet. Linux has no Windows-only failures (symbolic
// links, git hooks that are shell scripts) and no antivirus that scans every
// file that a test writes.
//
//     bun run test:wsl [<spec or folder>...]     (none: the whole suite)
//     bun run test:wsl --affected [<base>]       (the specs of `bun run test:affected`)
//     bun run test:wsl --setup                   (the set-up alone)
//
// Other arguments that start with `-` go to the runner of `bun run test`
// (`scripts/test.ts`): `--jobs N`, `--shard i/n`, the flags of `bun test`. The
// specs run in several processes at the same time. The first run sets up
// the folder `~/.dsebastien-website-tests` of WSL: the Bun of `packageManager`
// and the Node of `.nvmrc`, in that folder (no sudo, the Bun of the WSL user
// stays as it is), and the clone. A run installs the dependencies again only
// when `bun.lock` or a `package.json` changed. The temp folders and the new
// entries of `.cache/` that a run makes are removed at its end.
//
// The distribution is `Ubuntu`, or the one of TEST_WSL_DISTRO. On a machine
// that is not Windows, the specs run on the machine itself.

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const DISTRO = process.env['TEST_WSL_DISTRO'] ?? 'Ubuntu'

function fail(message: string): never {
    process.stderr.write(`test:wsl: ${message}\n`)
    process.exit(2)
}

function git(args: readonly string[]): string {
    const child = Bun.spawnSync(['git', ...args], { cwd: ROOT, stdout: 'pipe', stderr: 'pipe' })
    if (child.exitCode !== 0) fail(`git ${args.join(' ')} failed: ${child.stderr.toString()}`)
    return child.stdout.toString()
}

/** A spec argument as a path that `bun test` reads as a path: `./` and forward slashes. */
function specArgument(arg: string): string {
    const path = isAbsolute(arg) ? relative(ROOT, arg) : arg
    const posix = path.replaceAll('\\', '/').replace(/^\.\//u, '')
    if (posix.startsWith('../')) fail(`${arg} is outside the repository`)
    return `./${posix}`
}

interface Request {
    readonly setup: boolean
    readonly testArgs: string[]
}

function request(args: readonly string[]): Request {
    const testArgs: string[] = []
    const runnerArgs: string[] = []
    let setup = false
    for (let at = 0; at < args.length; at += 1) {
        const arg = args[at] ?? ''
        if (arg === '--setup') {
            setup = true
        } else if (arg === '--affected') {
            const next = args[at + 1]
            const base =
                next !== undefined && !next.startsWith('-') && !existsSync(join(ROOT, next))
                    ? next
                    : 'origin/main'
            if (base === next) at += 1
            const selection = selectSpecs(workingTree(ROOT), changedFiles(ROOT, base))
            if (selection.specs.size === 0) {
                process.stdout.write(
                    `test:wsl: no spec can be affected by the changes against ${base}.\n`
                )
                process.exit(0)
            }
            process.stdout.write(
                `test:wsl: ${String(selection.specs.size)} spec files${selection.everything ? ' (the whole suite)' : ''}, against ${base}.\n`
            )
            if (!selection.everything)
                testArgs.push(...[...selection.specs.keys()].map((s) => `./${s}`))
        } else {
            runnerArgs.push(arg)
        }
    }
    // The paths and the flags of the runner (`scripts/test.ts`), with its own parser.
    let split: ReturnType<typeof splitArguments>
    try {
        split = splitArguments(runnerArgs)
    } catch (error) {
        fail(error instanceof Error ? error.message : String(error))
    }
    testArgs.push(...split.options.flatMap((option) => option.args))
    testArgs.push(...split.patterns.map(specArgument))
    return { setup, testArgs }
}

/** The files of the worktree that differ from its commit: to copy, and to delete. */
function uncommitted(): { copy: string[]; executable: string[]; remove: string[] } {
    const entries = git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'])
        .split('\0')
        .filter((entry) => entry.length > 3)
        .map((entry) => entry.slice(3))
    const copy = entries.filter((path) => existsSync(join(ROOT, path)))
    const remove = entries.filter((path) => !existsSync(join(ROOT, path)))
    const tracked = new Map<string, string>()
    if (copy.length > 0) {
        for (const line of git(['ls-files', '-s', '-z', '--', ...copy]).split('\0')) {
            const match = /^(\d+) \S+ \d\t(.*)$/su.exec(line)
            if (match?.[1] !== undefined && match[2] !== undefined) tracked.set(match[2], match[1])
        }
    }
    const executable = copy.filter((path) => {
        const mode = tracked.get(path)
        if (mode !== undefined) return mode === '100755'
        return readFileSync(join(ROOT, path)).subarray(0, 2).toString() === '#!'
    })
    return { copy, executable, remove }
}

/** The hash of what the install reads: `bun.lock` and every `package.json`. */
function installHash(): string {
    const hasher = new Bun.CryptoHasher('sha256')
    const files = workingTree(ROOT)
        .files.filter((path) => path === 'bun.lock' || path.endsWith('package.json'))
        .sort()
    for (const path of files) {
        hasher.update(`${path}\0`)
        hasher.update(readFileSync(join(ROOT, path)))
    }
    return hasher.digest('hex')
}

function quoted(value: string): string {
    return `'${value.replaceAll("'", "'\\''")}'`
}

/** The script that runs inside WSL, next to the lists of files. */
function script(values: Record<string, string>): string {
    const head = Object.entries(values)
        .map(([name, value]) => `${name}=${quoted(value)}`)
        .join('\n')
    return `#!/usr/bin/env bash
set -euo pipefail
${head}
LISTS="$(cd "$(dirname "$0")" && pwd)"
say() { printf 'test:wsl: %s\\n' "$*"; }

HOME_DIR="$HOME/.dsebastien-website-tests"
CLONE="$HOME_DIR/clone"
mkdir -p "$HOME_DIR"
case "$(uname -m)" in
    x86_64)
        BUN_ASSET=bun-linux-x64
        grep -q avx2 /proc/cpuinfo || BUN_ASSET=bun-linux-x64-baseline
        NODE_ASSET="node-v$NODE_VERSION-linux-x64"
        ;;
    aarch64)
        BUN_ASSET=bun-linux-aarch64
        NODE_ASSET="node-v$NODE_VERSION-linux-arm64"
        ;;
    *) say "no Bun for $(uname -m)"; exit 2 ;;
esac
BUN_DIR="$HOME_DIR/bun-$BUN_VERSION"
NODE_DIR="$HOME_DIR/node-$NODE_VERSION"

# A download, checked against the SHA-256 sums that its release publishes.
fetch_checked() {
    local url="$1" sums="$2" name="$3" out="$4"
    curl -fsSL -o "$out" "$url/$name"
    local expected actual
    expected="$(curl -fsSL "$url/$sums" | awk -v f="$name" '$2 == f || $2 == "*" f { print $1 }')"
    actual="$(sha256sum "$out" | cut -d ' ' -f 1)"
    if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
        say "the SHA-256 sum of $name does not match its release"
        exit 2
    fi
}

if [ ! -x "$BUN_DIR/bun" ]; then
    say "installs Bun $BUN_VERSION into $BUN_DIR"
    work="$(mktemp -d)"
    fetch_checked "https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION" \\
        SHASUMS256.txt "$BUN_ASSET.zip" "$work/bun.zip"
    unzip -q "$work/bun.zip" -d "$work"
    mkdir -p "$BUN_DIR"
    mv "$work/$BUN_ASSET/bun" "$BUN_DIR/bun"
    ln -sf bun "$BUN_DIR/bunx"
    rm -rf "$work"
fi
if [ ! -x "$NODE_DIR/bin/node" ]; then
    say "installs Node $NODE_VERSION into $NODE_DIR"
    work="$(mktemp -d)"
    fetch_checked "https://nodejs.org/dist/v$NODE_VERSION" SHASUMS256.txt \\
        "$NODE_ASSET.tar.gz" "$work/node.tar.gz"
    tar -xzf "$work/node.tar.gz" -C "$work"
    mv "$work/$NODE_ASSET" "$NODE_DIR"
    rm -rf "$work"
fi
# Linux tools only: no program of Windows through the path of WSL.
export PATH="$BUN_DIR:$NODE_DIR/bin:$HOME/.cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

COMMON="$(wslpath -u "$WIN_COMMON")"
WORKTREE="$(wslpath -u "$WIN_WORKTREE")"
if [ ! -d "$CLONE/.git" ]; then
    say "clones the repository into $CLONE"
    git clone --quiet --no-checkout "$COMMON" "$CLONE"
fi
cd "$CLONE"
git fetch --quiet --no-tags \\
    --upload-pack='git -c uploadpack.allowAnySHA1InWant=true upload-pack' "$COMMON" "$COMMIT"
git checkout --quiet --force --detach "$COMMIT"
git clean -fdq
if [ -s "$LISTS/copy" ]; then
    (cd "$WORKTREE" && tar -cf - --null -T "$LISTS/copy") | tar -xmf - --no-same-permissions
    xargs -0 -a "$LISTS/copy" chmod 644 --
fi
if [ -s "$LISTS/executable" ]; then xargs -0 -a "$LISTS/executable" chmod 755 --; fi
if [ -s "$LISTS/remove" ]; then xargs -0 -a "$LISTS/remove" rm -f --; fi
say "clone at $COMMIT, with $(tr -cd '\\0' < "$LISTS/copy" | wc -c) changed and $(tr -cd '\\0' < "$LISTS/remove" | wc -c) deleted files of the worktree"

if [ ! -d node_modules ] || [ "$(cat node_modules/.test-wsl-install 2>/dev/null || true)" != "$INSTALL_HASH" ]; then
    say "bun install --frozen-lockfile"
    bun install --frozen-lockfile
    printf '%s' "$INSTALL_HASH" > node_modules/.test-wsl-install
fi
if [ "$SETUP" = 1 ]; then
    say "set up in $HOME_DIR"
    exit 0
fi

RUN_TMP="$(mktemp -d "$HOME_DIR/run.XXXXXX")"
mkdir -p .cache
ls -A .cache > "$RUN_TMP.cache"
cleanup() {
    rm -rf "$RUN_TMP"
    if [ -f "$RUN_TMP.cache" ]; then
        ls -A "$CLONE/.cache" | while IFS= read -r entry; do
            grep -qxF -- "$entry" "$RUN_TMP.cache" || rm -rf -- "$CLONE/.cache/$entry"
        done
        rm -f "$RUN_TMP.cache"
    fi
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP
export TMPDIR="$RUN_TMP"
start=$SECONDS
set +e
bun run test "$@"
status=$?
set -e
say "bun run test ended in $((SECONDS - start)) s with exit code $status"
exit "$status"
`
}

async function main(): Promise<number> {
    const { setup, testArgs } = request(process.argv.slice(2))

    if (process.platform !== 'win32') {
        if (setup) return 0
        process.stdout.write('test:wsl: not Windows, the specs run on this machine.\n')
        const child = Bun.spawn([process.execPath, 'scripts/test.ts', ...testArgs], {
            cwd: ROOT,
            stdio: ['inherit', 'inherit', 'inherit']
        })
        return await child.exited
    }

    const manifest: unknown = await Bun.file(join(ROOT, 'package.json')).json()
    const manager =
        typeof manifest === 'object' && manifest !== null && 'packageManager' in manifest
            ? String(manifest.packageManager)
            : ''
    const bunVersion = /^bun@(\d+\.\d+\.\d+)$/u.exec(manager)?.[1]
    if (bunVersion === undefined) fail('package.json names no version of Bun in packageManager')
    const nodeVersion = readFileSync(join(ROOT, '.nvmrc'), 'utf8').trim().replace(/^v/u, '')

    const { copy, executable, remove } = uncommitted()
    const lists = join(ROOT, '.cache', 'test-wsl', String(process.pid))
    await mkdir(lists, { recursive: true })
    try {
        const nul = (paths: string[]): string => paths.map((path) => `${path}\0`).join('')
        await writeFile(join(lists, 'copy'), nul(copy))
        await writeFile(join(lists, 'executable'), nul(executable))
        await writeFile(join(lists, 'remove'), nul(remove))
        await writeFile(
            join(lists, 'run.sh'),
            script({
                WIN_WORKTREE: ROOT,
                WIN_COMMON: git(['rev-parse', '--path-format=absolute', '--git-common-dir']).trim(),
                COMMIT: git(['rev-parse', 'HEAD']).trim(),
                INSTALL_HASH: installHash(),
                BUN_VERSION: bunVersion,
                NODE_VERSION: nodeVersion,
                SETUP: setup ? '1' : '0'
            })
        )
        const where = Bun.spawnSync(['wsl.exe', '-d', DISTRO, '-e', 'wslpath', '-u', lists], {
            stdout: 'pipe',
            stderr: 'pipe'
        })
        if (where.exitCode !== 0) {
            fail(`WSL with ${DISTRO} is not available: run \`bun run test:affected\` instead`)
        }
        const child = Bun.spawn(
            [
                'wsl.exe',
                '-d',
                DISTRO,
                '-e',
                'bash',
                `${where.stdout.toString().trim()}/run.sh`,
                ...testArgs
            ],
            { cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit'] }
        )
        return await child.exited
    } finally {
        await rm(lists, { recursive: true, force: true })
    }
}

process.exit(await main())
