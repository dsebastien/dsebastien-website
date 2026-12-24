import { readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import {
    checkContentCopy,
    checkCopyForUpload,
    withdrawnAttachmentKeys
} from '../apps/site/worker/content-copy.ts'
import { processIsAlive, takeDeployLock } from '../apps/site/worker/deploy-lock.ts'
import {
    deployToken,
    releaseImages,
    targetFrom,
    usedAttachmentKeys
} from '../apps/site/worker/deployment.ts'
import { attachmentFolder, encodeVariants } from '../apps/site/worker/image-variants.ts'
import { r2Storage } from '../apps/site/worker/r2.ts'
import { takeSharedLockFor, type SharedLock } from '../apps/site/worker/shared-lock.ts'
import { recordOfHost, uploadAhead } from '../apps/site/worker/release.ts'

// The upload ahead of a build (issues 87 and 290, R92 and R196): it uploads
// each attachment of the published entries that the object storage of a
// target lacks, then makes and uploads each missing variant of their images,
// with no build and no deployment. A build at Cloudflare has no attachment
// folder, so run this on the machine that has it, before that build. A
// deployment from this machine does both itself, but a takedown makes no
// variant; run it also after a change of the generation of the variants.
//
//     bun run variants --target <file> --content-store <folder> --attachments <folder>
//
// It takes the two locks of the deployments of the target. Before anything
// leaves the machine, the copy of the content store must be clean, at the
// `main` of the content store, hold the live release and be sealed (R104), so
// it needs VAULT_PUBLISH_SEAL_KEY, as a deployment does. A file under a guard
// (`withdrawn.json`) and its variants are never uploaded. A key that is
// neither in the folder nor in the storage, a file that is not the file of
// its key and a file above the size limit stop it. A variant that it cannot
// make is a warning that names its image: its pages give the file of the
// image. It ends with the code 0 only when the storage has every attachment.
// It deletes nothing: the next deployment cleans the object storage. The
// token is the one of a deployment. The logic is `uploadAhead()` of
// `apps/site/worker/release.ts`.

const ROOT = fileURLToPath(new URL('..', import.meta.url))

const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
        'target': { type: 'string' },
        'content-store': { type: 'string' },
        'attachments': { type: 'string' }
    },
    strict: true
})

async function folder(option: string, path: string | undefined): Promise<string> {
    if (path === undefined) {
        throw new Error(`--${option} <folder> is required`)
    }
    const full = resolve(path)
    if (!(await stat(full).catch(() => undefined))?.isDirectory()) {
        throw new Error(`${full} is not a folder`)
    }
    return full
}

async function main(): Promise<number> {
    if (values.target === undefined) {
        throw new Error('--target <file> is required')
    }
    const target = targetFrom(JSON.parse(await readFile(resolve(values.target), 'utf8')))
    const store = await folder('content-store', values['content-store'])
    const attachments = await folder('attachments', values.attachments)
    const token = deployToken(process.env)
    if (token === undefined) {
        throw new Error('NOTES_DEPLOY_CLOUDFLARE_API_TOKEN and CLOUDFLARE_API_TOKEN are not set')
    }
    const lock = await takeDeployLock(join(ROOT, '.cache', 'deploy', target.worker, 'lock'), {
        pid: process.pid,
        now: () => new Date(),
        isAlive: processIsAlive
    })
    // The shared lock after the file lock (issue 290, R191); a refusal lets go of the file lock.
    let claim: SharedLock
    try {
        claim = await takeSharedLockFor(
            { accountId: target.accountId, bucket: target.bucket, token },
            join(ROOT, '.cache', 'deploy', target.worker, 'claim')
        )
    } catch (error) {
        await lock.release()
        throw error
    }
    try {
        if (lock.warning !== undefined) {
            console.warn(lock.warning)
        }
        let head: string | undefined
        const result = await uploadAhead({
            guard: async () => {
                head = await checkCopyForUpload(
                    store,
                    process.env,
                    await recordOfHost(`https://${target.host}/`)
                )
            },
            unmoved: async () => {
                if ((await checkContentCopy(store, false)) !== head) {
                    throw new Error('the copy of the content store moved: run the command again')
                }
            },
            withdrawnKeys: () => withdrawnAttachmentKeys(store),
            usedKeys: () => usedAttachmentKeys(store),
            images: () => releaseImages(store),
            storage: r2Storage({ accountId: target.accountId, bucket: target.bucket, token }),
            attachments: attachmentFolder(attachments),
            encode: encodeVariants,
            // It makes them all, with no time limit.
            now: () => new Date(),
            encodeTimeLimit: Number.POSITIVE_INFINITY,
            log: (line) => {
                console.error(line)
            }
        })
        for (const warning of result.warnings) {
            console.warn(`warning: ${warning}`)
        }
        console.error(
            `${String(result.attachments)} attachments uploaded; ${String(result.images)} images with variants; ${String(result.variants)} variants uploaded, ${String(result.warnings.length)} warning(s)`
        )
        return 0
    } finally {
        await claim.release()
        await lock.release()
    }
}

try {
    process.exitCode = await main()
} catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
}
