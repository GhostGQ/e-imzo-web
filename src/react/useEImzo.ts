import { useCallback, useMemo, useRef, useState } from 'react'

import { EImzoError, mapError } from '../core/errors'
import type { CertStatus, Certificate, IEImzoCore, SignOptions, SignResult } from '../core/types'
import { useEImzoContext } from './context'
import {
  useBrowserLayoutEffect,
  useEImzoLifecycle,
  type EImzoStatus,
  type UseEImzoLifecycleOptions,
} from './useEImzoLifecycle'

export type { EImzoStatus } from './useEImzoLifecycle'

export type SignOutcome =
  | { ok: true; result: SignResult }
  | { ok: false; error: EImzoError }

const signingCores = new WeakSet<IEImzoCore>()

const missingChallenge = () =>
  new EImzoError('MISSING_CHALLENGE', 'getChallenge is required for signIn()/signWithUsbToken().')

export interface UseEImzoOptions {
  /**
   * Fetches the exact text to sign. Pass the signal to the request to support cancellation.
   * Required only for `signIn()` / `signWithUsbToken()`.
   */
  getChallenge?: (signal: AbortSignal) => Promise<string>
  /** Called with the signature result on success. */
  onSuccess?: (result: SignResult) => void
  /** Called with a typed error while the signing context is still active. */
  onError?: (error: EImzoError) => void
  /**
   * Extra document payload merged with the challenge when `isOnlyChallenge` is false.
   * @deprecated Fetch the challenge yourself and call
   * `signData(cert, JSON.stringify({ ...doc, challenge }))`. Still supported.
   */
  documentToSign?: Record<string, unknown>
  /**
   * true (default): sign only the challenge (login). false: sign `{...documentToSign, challenge}`.
   * @deprecated Fetch the challenge yourself and call
   * `signData(cert, JSON.stringify({ ...doc, challenge }))`. Still supported.
   */
  isOnlyChallenge?: boolean
  /**
   * Standalone core, for use WITHOUT `<EImzoProvider>`. When a provider is present it
   * is used and this is ignored. When absent, the hook manages this core's lifecycle.
   */
  core?: IEImzoCore
  /** Standalone-only: run init on mount. Default true. Ignored under a provider. */
  autoInit?: boolean
}

export interface UseEImzoReturn {
  status: EImzoStatus
  certificates: Certificate[]
  selectedCert: Certificate | null
  /** Latest error, whether from init (provider/standalone) or signing. */
  error: EImzoError | null

  isInstalling: boolean
  isLoadingChallenge: boolean
  isSigning: boolean
  isUsbTokenSigning: boolean

  initialize: () => Promise<void>
  refreshCertificates: () => Promise<void>
  selectCert: (cert: Certificate) => void
  selectCertBySerial: (serialNumber: string) => void

  /** Challenge-response with a file/token certificate (defaults to the selected cert). */
  signIn: (cert?: Certificate | null) => Promise<SignOutcome>
  /** Challenge-response via the USB-token / ID-card flow. */
  signWithUsbToken: () => Promise<SignOutcome>
  /**
   * Sign arbitrary `data` with an explicit certificate (no challenge; not defaulted to the
   * selected cert). Use `{ encoding: 'base64' }` to sign the exact bytes of a file.
   */
  signData: (cert: Certificate | null | undefined, data: string, options?: SignOptions) => Promise<SignOutcome>
  /** Sign arbitrary `data` via the USB-token / ID-card flow (no challenge). */
  signDataWithUsbToken: (data: string, options?: SignOptions) => Promise<SignOutcome>

  // Manual script-loading handlers for Next.js <Script> (standalone mode).
  onBaseScriptLoad: () => void
  onClientScriptLoad: () => void
  onScriptError: (error?: unknown) => void

  getCertStatus: (cert: Certificate) => CertStatus
  isCertExpired: (cert: Certificate) => boolean
}

export function useEImzo(options: UseEImzoOptions): UseEImzoReturn {
  const {
    getChallenge,
    onSuccess,
    onError,
    documentToSign,
    isOnlyChallenge = true,
    core: standaloneCore,
    autoInit = true,
  } = options

  const ctx = useEImzoContext()

  // Standalone lifecycle is active only when there is no provider AND a core was passed.
  // Hooks are always called (with a possibly-null core) to keep call order stable.
  const lifecycleOptions: UseEImzoLifecycleOptions = { autoInit, onError }
  const standalone = useEImzoLifecycle(ctx ? null : standaloneCore ?? null, lifecycleOptions)

  const lifecycle = ctx ?? standalone
  const core = lifecycle.core

  const selectedCert = lifecycle.selectedCert
  const scope = useMemo(() => ({
    active: true,
    operation: undefined as { controller: AbortController; selection?: Certificate | null } | undefined,
  }), [core])
  const [progress, setProgress] = useState<{
    scope: typeof scope
    kind: 'certificate' | 'usb'
    fetching: boolean
  } | null>(null)
  const [signError, setSignError] = useState<{ scope: typeof scope; error: EImzoError } | null>(null)
  const callbacks = useRef({ getChallenge, onSuccess, onError })

  useBrowserLayoutEffect(() => {
    callbacks.current = { getChallenge, onSuccess, onError }
  }, [getChallenge, onSuccess, onError])

  useBrowserLayoutEffect(() => {
    scope.active = true
    return () => {
      scope.active = false
      scope.operation?.controller.abort()
    }
  }, [scope])

  useBrowserLayoutEffect(() => {
    const operation = scope.operation
    if (operation && operation.selection !== undefined && operation.selection !== selectedCert) {
      operation.controller.abort()
    }
  }, [scope, selectedCert])

  const getChallengeData = useCallback(async (signal: AbortSignal): Promise<string> => {
    const fetchChallenge = callbacks.current.getChallenge
    if (!fetchChallenge) throw missingChallenge()
    const challenge = await fetchChallenge(signal)
    if (signal.aborted) return ''
    if (typeof challenge !== 'string' || challenge.trim() === '') {
      throw new EImzoError('UNKNOWN', 'Challenge cannot be empty.')
    }
    return isOnlyChallenge ? challenge : JSON.stringify({ ...documentToSign, challenge })
  }, [isOnlyChallenge, documentToSign])

  // Shared runner for challenge flows (`challenge: true`) and direct data signing (`data`).
  const runSign = useCallback(async (request: {
    kind: 'certificate' | 'usb'
    target?: Certificate | null
    /** Selection the operation is bound to; a different selectedCert aborts it. undefined = unbound. */
    selection?: Certificate | null
    challenge?: boolean
    data?: string
    options?: SignOptions
  }): Promise<SignOutcome> => {
    const { kind, target, challenge, options } = request
    const cancelled = () => new EImzoError('USER_CANCELLED', 'The signing context changed.')
    const fail = (error: EImzoError): SignOutcome => {
      if (scope.active) {
        setSignError({ scope, error })
        callbacks.current.onError?.(error)
      }
      return { ok: false, error }
    }
    if (!scope.active) return { ok: false, error: cancelled() }
    if (!core) return fail(new EImzoError('UNKNOWN', 'Wrap in <EImzoProvider> or pass a core.'))
    if (signingCores.has(core)) {
      return fail(new EImzoError('SIGNING_IN_PROGRESS', 'A signing operation is already in progress.'))
    }
    if (kind === 'certificate' && !target) {
      return fail(new EImzoError('INVALID_CERTIFICATE', 'No certificate selected.'))
    }
    if (challenge && !callbacks.current.getChallenge) return fail(missingChallenge())

    const controller = new AbortController()
    scope.operation = { controller, selection: request.selection }
    signingCores.add(core)
    setSignError(null)
    setProgress({ scope, kind, fetching: Boolean(challenge) })

    let result: SignResult
    try {
      let data = request.data as string
      if (challenge) {
        data = await getChallengeData(controller.signal)
        if (controller.signal.aborted) return { ok: false, error: cancelled() }
        setProgress({ scope, kind, fetching: false })
      }
      // Pass options only when given so existing calls keep their exact arguments.
      result = target
        ? await (options ? core.sign(target, data, options) : core.sign(target, data))
        : await (options ? core.signWithUsbToken(data, options) : core.signWithUsbToken(data))
    } catch (e) {
      if (controller.signal.aborted) return { ok: false, error: cancelled() }
      return fail(mapError(e))
    } finally {
      signingCores.delete(core)
      scope.operation = undefined
      if (scope.active) setProgress(null)
    }

    if (controller.signal.aborted) return { ok: false, error: cancelled() }
    setSignError(null)
    callbacks.current.onSuccess?.(result)
    return { ok: true, result }
  }, [core, scope, getChallengeData])

  const signIn = useCallback(
    (cert?: Certificate | null) => runSign({
      kind: 'certificate', target: cert ?? selectedCert, selection: selectedCert, challenge: true,
    }),
    [runSign, selectedCert]
  )
  const signWithUsbToken = useCallback(
    () => runSign({ kind: 'usb', challenge: true }),
    [runSign]
  )
  const signData = useCallback(
    (cert: Certificate | null | undefined, data: string, options?: SignOptions) =>
      runSign({ kind: 'certificate', target: cert ?? null, data, options }),
    [runSign]
  )
  const signDataWithUsbToken = useCallback(
    (data: string, options?: SignOptions) => runSign({ kind: 'usb', data, options }),
    [runSign]
  )
  const currentProgress = progress?.scope === scope ? progress : null

  return {
    status: lifecycle.status,
    certificates: lifecycle.certificates,
    selectedCert: lifecycle.selectedCert,
    error: (signError?.scope === scope ? signError.error : null) ?? lifecycle.error,
    isInstalling: lifecycle.status === 'installing' || lifecycle.status === 'loading_scripts',
    isLoadingChallenge: currentProgress?.fetching ?? false,
    isSigning: currentProgress?.kind === 'certificate',
    isUsbTokenSigning: currentProgress?.kind === 'usb',
    initialize: lifecycle.initialize,
    refreshCertificates: lifecycle.refreshCertificates,
    selectCert: lifecycle.selectCert,
    selectCertBySerial: lifecycle.selectCertBySerial,
    signIn,
    signWithUsbToken,
    signData,
    signDataWithUsbToken,
    onBaseScriptLoad: lifecycle.onBaseScriptLoad,
    onClientScriptLoad: lifecycle.onClientScriptLoad,
    onScriptError: lifecycle.onScriptError,
    getCertStatus: lifecycle.getCertStatus,
    isCertExpired: lifecycle.isCertExpired,
  }
}
