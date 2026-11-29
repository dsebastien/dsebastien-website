import { fileURLToPath } from 'node:url'

// The one container image of the screenshots of the UI tests (issue 92): the
// Playwright image of the version of `@playwright/test`, by digest. Its
// browsers and fonts draw the reference images, in CI (the job `ui`) and on
// a machine with Docker:
//
//     bun run ui:docker [-- <arguments of playwright test>]
//     bun run ui:docker --update-snapshots     (accepts new reference images)
//
// After a run that writes reference images (`--update-snapshots`, `-u`), the
// container makes them smaller with no change of their pixels
// (`bun run ui:images`, issue 139).
//
// The container copies the files of the clone that git does not ignore (no
// `node_modules` of this system), installs them for Linux, runs `bun run ui`
// and copies back the reference images and the results (`.cache/ui/`), owned
// by the user of the clone on Linux. A
// guard test checks that the job `ui` of CI uses the same image.

/** The image, by digest. Raise it with `@playwright/test`, in the same commit. */
export const UI_CONTAINER_IMAGE =
    'mcr.microsoft.com/playwright:v1.65.1-noble@sha256:1507cbfc550a63a6b7396791ca4f00df17beb56342d2447b3f106c306f525579'

/** The commands in the container. `$@` holds the arguments of playwright test. */
export const SCRIPT = `set -eu
apt-get update -qq
apt-get install -y -qq --no-install-recommends git > /dev/null
git config --global --add safe.directory /src
npm install --global --silent "bun@$BUN_VERSION"
mkdir -p /work
cd /src
git ls-files -z --cached --others --exclude-standard | tar --null -T - -cf - | tar -C /work -xf -
cd /work
bun install --frozen-lockfile
set +e
bun run ui "$@"
code=$?
set -e
case " $* " in
    *" -u "* | *" --update-snapshots "* | *" --update-snapshots="*) bun run ui:images ;;
esac
rm -rf /src/apps/site/ui/__screenshots__ /src/.cache/ui
cp -r apps/site/ui/__screenshots__ /src/apps/site/ui/ 2>/dev/null || true
mkdir -p /src/.cache
cp -r .cache/ui /src/.cache/ 2>/dev/null || true
if [ -n "\${HOST_USER:-}" ]; then
    chown -R "$HOST_USER" /src/apps/site/ui/__screenshots__ /src/.cache/ui 2>/dev/null || true
fi
exit $code`

if (import.meta.main) {
    const root = fileURLToPath(new URL('..', import.meta.url))
    const manifest = (await Bun.file(`${root}/package.json`).json()) as unknown
    const manager: unknown =
        typeof manifest === 'object' && manifest !== null
            ? Reflect.get(manifest, 'packageManager')
            : undefined
    const bun = typeof manager === 'string' ? /^bun@(.+)$/u.exec(manager)?.[1] : undefined
    if (bun === undefined) {
        throw new Error('package.json names no version of Bun in `packageManager`')
    }
    const run = Bun.spawn(
        [
            'docker',
            'run',
            '--rm',
            '--ipc=host',
            '--mount',
            `type=bind,source=${root},target=/src`,
            '--env',
            `UI_CONTAINER=${UI_CONTAINER_IMAGE}`,
            '--env',
            `BUN_VERSION=${bun}`,
            '--env',
            'CI',
            // On Linux the copies get the owner of the clone, not root.
            ...(process.getuid === undefined || process.getgid === undefined
                ? []
                : ['--env', `HOST_USER=${String(process.getuid())}:${String(process.getgid())}`]),
            UI_CONTAINER_IMAGE,
            'bash',
            '-c',
            SCRIPT,
            'ui-container',
            ...Bun.argv.slice(2)
        ],
        { stdout: 'inherit', stderr: 'inherit' }
    )
    process.exit(await run.exited)
}
