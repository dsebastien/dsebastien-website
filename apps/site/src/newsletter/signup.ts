import { remember } from './bar.ts'

// The signup of the newsletter (NEWS-04), for every form of it: the bar of a
// note page, and the subscribe block and the exit popup of the home page
// (issue 200, one signup code). The service is the members API of the main
// site (Ghost 6 and later), called as `ghost-subscribe.js` of the author calls
// it (https://github.com/dsebastien/ghost-subscribe, MIT): an integrity token
// first, then the request of a signup with that token. This module is the
// only place that knows the service: a form sees a result, and the page has
// no address of the service outside its bundled script. A form shows the
// states of the bar (an error, the success, "already subscribed"), remembers
// a signup (the memory of `bar.ts`), and sends `newsletter_signup` with its
// place after the service sent the mail of a signup.
//
// Two parts: the service and its results, with no DOM (`signUp()`), then the
// view of a form (`startSignupForm()`). They stay in one module: a module of
// their own for the view would be one more file of issue 200.

// ---- The service, with no DOM ----

/** The main site, whose members API takes the signups. */
export const MEMBERS_SITE = 'https://www.dsebastien.net'

/** The subscribe page of the main site: the link of a page with no script. */
export const SIGNUP_PAGE = `${MEMBERS_SITE}/#/portal/signup`

/** The event of a signup (issue 200), with the place of its form in the property `position`. */
export const SIGNUP_EVENT = 'newsletter_signup'

/** The place of the form of the bar of a note page: the `position` of its event. */
export const BAR_POSITION = 'bar'

/** The place of the subscribe block of the home page: the `position` of its events, and its `data-subscribe`. */
export const HOME_POSITION = 'home'

/** The place of the exit popup of the home page: the `position` of its events, and its `data-subscribe`. */
export const EXIT_POSITION = 'exit'

/** The place of a signup form. */
export type SignupPosition = typeof BAR_POSITION | typeof HOME_POSITION | typeof EXIT_POSITION

/** The longest wait for a whole signup: the token and the request. */
const TIME_LIMIT = 10_000

/** The message of today when the service refuses with no message of its own. */
export const REFUSED_MESSAGE = 'Subscription failed. Please try again.'

/** What a signup gave. */
export type SignupResult =
    /** The service sent the mail that confirms the signup. */
    | { readonly kind: 'sent' }
    /** The address is a member already. */
    | { readonly kind: 'already' }
    /** The address is not one: nothing was sent. */
    | { readonly kind: 'invalid' }
    /** The service refused, with its message. */
    | { readonly kind: 'refused'; readonly message: string }
    /** The service could not be reached. */
    | { readonly kind: 'failed' }

/** The message of the first error of an answer of the service, if it has one. */
async function messageOf(answer: Response): Promise<string | undefined> {
    const data: unknown = await answer.json().catch(() => undefined)
    if (typeof data !== 'object' || data === null || !('errors' in data)) {
        return undefined
    }
    const errors = data.errors
    const first: unknown = Array.isArray(errors) ? errors[0] : undefined
    if (typeof first !== 'object' || first === null || !('message' in first)) {
        return undefined
    }
    return typeof first.message === 'string' && first.message !== '' ? first.message : undefined
}

/** Signs an address up for the newsletter. It never throws. */
export async function signUp(email: string, fetcher: typeof fetch = fetch): Promise<SignupResult> {
    const address = email.trim()
    if (!address.includes('@')) {
        return { kind: 'invalid' }
    }
    // One time limit for both calls, so a signup never waits more than this.
    const signal = AbortSignal.timeout(TIME_LIMIT)
    try {
        const token = await fetcher(`${MEMBERS_SITE}/members/api/integrity-token/`, {
            method: 'GET',
            headers: { 'app-pragma': 'no-cache', 'x-ghost-version': '6.0' },
            signal
        })
        if (!token.ok) {
            return { kind: 'failed' }
        }
        const integrityToken = await token.text()
        const answer = await fetcher(`${MEMBERS_SITE}/members/api/send-magic-link`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
            body: JSON.stringify({ email: address, emailType: 'subscribe', integrityToken }),
            signal
        })
        // The service answers 201 when it sent the mail.
        if (answer.status === 201) {
            return { kind: 'sent' }
        }
        const message = await messageOf(answer)
        if (message !== undefined && /\balready\b/iu.test(message)) {
            return { kind: 'already' }
        }
        return { kind: 'refused', message: message ?? REFUSED_MESSAGE }
    } catch {
        return { kind: 'failed' }
    }
}

// ---- The view of a form ----

/** The messages of a form, as the current site writes them. */
export const MESSAGES = {
    sent: 'Success! Please check your email to confirm your subscription.',
    already: 'You are already subscribed. Thank you!',
    invalid: 'Please enter a valid email address',
    failed: 'Network error. Please check your connection and try again.'
} as const

/** True when the reader is a member after the signup: the mail was sent, or the address was one already. */
export function succeeded(result: SignupResult): boolean {
    return result.kind === 'sent' || result.kind === 'already'
}

/** The text of the message of a result. */
function textOf(result: SignupResult): string {
    return result.kind === 'refused' ? result.message : MESSAGES[result.kind]
}

/**
 * Sends `newsletter_signup` through `window.plausible`, as `ads/cta.ts` sends
 * `cta_clicked`. The part `cta` of the shared script, on every page with
 * scripts, makes that call the queue of the analytics before the script of
 * the proxy loads: this module adds no queue of its own. It never throws:
 * the event never breaks the form.
 */
function sendSignup(window: Window, position: SignupPosition): void {
    try {
        const host = window as Window & {
            plausible?: (event: string, options: { props: Record<string, string> }) => void
        }
        host.plausible?.(SIGNUP_EVENT, { props: { position } })
    } catch {
        // No analytics: the signup went through all the same.
    }
}

/** A signup form and its message, a live region that is empty until a result. */
export interface SignupParts {
    /**
     * The form, with its email field and its submit button. It may wait
     * `invisible` in the HTML: it shows once its submit is taken over, so a
     * submit never sends the form to the page with the address in its URL.
     */
    readonly form: HTMLFormElement
    readonly message: HTMLElement
}

export interface SignupOptions {
    /** The place of the form: the property `position` of the event. */
    readonly position: SignupPosition
    readonly window: Window
    /** The local storage, when the browser gives it: the memory of a signup. */
    readonly storage: Storage | undefined
    readonly fetcher?: typeof fetch
    /** Called when a signup starts. */
    readonly started?: () => void
    /** Called with the result, once its message shows. */
    readonly ended?: (result: SignupResult) => void
}

/** True while a signup of the form runs. */
export function isBusy(form: Element): boolean {
    return form.getAttribute('aria-busy') === 'true'
}

/**
 * Runs the signups of a form, and shows it: one at a time, the form busy meanwhile, then
 * the message of the result. After an error the focus goes back to the
 * field. After a success the browser remembers the signup, and a sent mail
 * sends the event of the place. False when the form lacks a part.
 */
export function startSignupForm({ form, message }: SignupParts, options: SignupOptions): boolean {
    const email = form.querySelector<HTMLInputElement>('input[type="email"]')
    const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')
    if (email === null || submit === null) {
        return false
    }
    form.addEventListener('submit', (event) => {
        event.preventDefault()
        if (submit.disabled) return
        message.textContent = ''
        submit.disabled = true
        form.setAttribute('aria-busy', 'true')
        options.started?.()
        void signUp(email.value, options.fetcher).then((result) => {
            submit.disabled = false
            form.removeAttribute('aria-busy')
            message.textContent = textOf(result)
            message.dataset['kind'] = succeeded(result) ? 'success' : 'error'
            if (!succeeded(result)) {
                email.focus({ preventScroll: true })
            } else {
                if (options.storage !== undefined) remember(options.storage, 'signed-up')
                if (result.kind === 'sent') sendSignup(options.window, options.position)
            }
            options.ended?.(result)
        })
    })
    form.classList.remove('invisible')
    return true
}
