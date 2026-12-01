import sheet from '../styles/motion.css?url'
import { startMotion } from './motion.ts'

// What the loader of every page imports at `load` (`startPwa()` of
// `pwa/start.ts`, issue 153, R127): the script of the motion, with the
// address of the late style sheet, which the build gives its hash. The style
// sheet is a file of its own: the host and the service worker keep it as
// every file of `_astro/`.
startMotion(window, sheet)
