import type { APIRoute } from 'astro'
import png192 from '../../icons/icon-192.png?url&no-inline'
import png512 from '../../icons/icon-512.png?url&no-inline'
import maskable from '../../icons/icon-maskable-512.png?url&no-inline'
import vector from '../../icons/favicon.svg?url&no-inline'
import { webManifest } from '../../pwa/manifest.ts'

// The web app manifest (issue 109, `MANIFEST_PATH`): the head of every page
// with scripts names it. The icons are files of the build, named by a hash.
export const GET: APIRoute = () =>
    new Response(
        `${JSON.stringify(webManifest({ vector, png192, png512, maskable }), null, 4)}\n`,
        {
            headers: { 'content-type': 'application/manifest+json; charset=utf-8' }
        }
    )
