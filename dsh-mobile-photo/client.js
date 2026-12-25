/**
 * @local/dsh-mobile-photo — phone-only photo button for the DSH Web composer.
 *
 * The browser module deliberately uses only the shipped React seat and the
 * existing DSH conversation services. Upload, progress, retry, draft removal,
 * image admission and prompt submission remain owned by DSH.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-mobile-photo',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useRef, useState } = React

    const SLOT = 'conversation.input.left'
    const PLUGIN_ID = 'mobile-photo'
    const PHONE_VIEWPORT = '(max-width: 1024px) and (pointer: coarse) and (hover: none)'
    const SUPPORTED = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
    const SUPPORTED_SET = new Set(SUPPORTED)
    const FROZEN_PHASES = new Set(['adjudicating', 'submitting', 'sending'])
    const IMAGE_NAME = /\.(?:png|jpe?g|webp|gif|heic|heif|avif|bmp|tiff?|jfif)$/i

    const COPY = {
      label: '发送图片',
      unavailable: '当前输入框暂时不能添加图片。',
      notImage: '只能选择图片。',
      unsupported: '这张照片的格式暂时无法读取，请选择 JPG、PNG、WebP 或 GIF 图片。',
      failed: '图片没能加入输入框，请重试。',
    }

    class PickedFileError extends Error {}

    function byteText(bytes) {
      if (bytes >= 1024 * 1024) {
        const value = bytes / (1024 * 1024)
        return `${Number.isInteger(value) ? value : value.toFixed(1)} MB`
      }
      if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
      return `${bytes} B`
    }

    function sniffImageType(bytes) {
      if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50
        && bytes[2] === 0x4e && bytes[3] === 0x47 && bytes[4] === 0x0d
        && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png'
      if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
      if (bytes.length >= 6) {
        const head = String.fromCharCode(...bytes.slice(0, 6))
        if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif'
      }
      if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF'
        && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'image/webp'
      return undefined
    }

    async function withKnownType(file) {
      const declared = typeof file.type === 'string' ? file.type.toLowerCase() : ''
      if (SUPPORTED_SET.has(declared)) return file.type === declared ? file : new File([file], file.name || 'image', { type: declared, lastModified: file.lastModified })
      let bytes
      try {
        bytes = new Uint8Array(await file.slice(0, 16).arrayBuffer())
      } catch {
        bytes = new Uint8Array(0)
      }
      const sniffed = sniffImageType(bytes)
      if (sniffed !== undefined) {
        return new File([file], file.name || 'image', { type: sniffed, lastModified: file.lastModified || Date.now() })
      }
      return undefined
    }

    async function decodeImage(file) {
      if (typeof createImageBitmap === 'function') {
        try {
          const bitmap = await createImageBitmap(file)
          if (bitmap.width > 0 && bitmap.height > 0) {
            return {
              source: bitmap,
              width: bitmap.width,
              height: bitmap.height,
              close() { try { bitmap.close() } catch {} },
            }
          }
          try { bitmap.close() } catch {}
        } catch {}
      }
      const url = URL.createObjectURL(file)
      try {
        const image = await new Promise((resolve, reject) => {
          const image = new Image()
          image.onload = () => resolve(image)
          image.onerror = () => reject(new Error('image decode failed'))
          image.src = url
        })
        if (image.naturalWidth <= 0 || image.naturalHeight <= 0) throw new Error('empty image')
        return {
          source: image,
          width: image.naturalWidth,
          height: image.naturalHeight,
          close() { URL.revokeObjectURL(url) },
        }
      } catch (error) {
        URL.revokeObjectURL(url)
        throw error
      }
    }

    async function toJpeg(file) {
      const image = await decodeImage(file)
      let canvas
      try {
        canvas = document.createElement('canvas')
        canvas.width = image.width
        canvas.height = image.height
        const context = canvas.getContext('2d')
        if (context === null) throw new Error('canvas unavailable')
        context.fillStyle = '#fff'
        context.fillRect(0, 0, image.width, image.height)
        context.drawImage(image.source, 0, 0)
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9))
        if (blob === null) throw new Error('jpeg encode failed')
        const base = (file.name || 'photo').replace(/\.[^./\\]+$/, '').slice(0, 140) || 'photo'
        return new File([blob], `${base}.jpg`, { type: 'image/jpeg', lastModified: Date.now() })
      } finally {
        image.close()
        if (canvas !== undefined) {
          canvas.width = 0
          canvas.height = 0
        }
      }
    }

    /**
     * Produce a File whose declared type is one DSH's image pipeline accepts.
     * Supported originals pass through untouched. Other browser-decodable
     * images (notably HEIC on Safari) take a local JPEG conversion fallback.
     */
    async function normalizeImage(file) {
      const known = await withKnownType(file)
      if (known !== undefined) return known
      const declared = typeof file.type === 'string' ? file.type.toLowerCase() : ''
      const imageLike = declared.startsWith('image/') || IMAGE_NAME.test(file.name || '')
      if (!imageLike) throw new PickedFileError(COPY.notImage)
      try {
        return await toJpeg(file)
      } catch (error) {
        console.warn('[mobile-photo] image conversion failed', error)
        throw new PickedFileError(COPY.unsupported)
      }
    }

    const CSS = `
.dsh-mobile-photo-wrap { position: relative; display: inline-flex; align-items: center; min-width: 0; }
.dsh-mobile-photo {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  min-height: 32px; padding: 0 11px; box-sizing: border-box;
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary);
  appearance: none; -webkit-appearance: none; margin: 0;
  font: inherit; font-size: 13px; font-weight: 500; line-height: 1;
  white-space: nowrap; cursor: pointer; touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}
.dsh-mobile-photo:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-1); border-color: var(--dsw-alias-border-l2); }
.dsh-mobile-photo:active:not(:disabled) { background: var(--dsw-alias-bg-layer-1); }
.dsh-mobile-photo:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dsh-mobile-photo:disabled { opacity: 0.5; cursor: default; }
.dsh-mobile-photo svg { display: block; flex: none; }
.dsh-mobile-photo-spin { animation: dsh-mobile-photo-spin 0.9s linear infinite; }
@keyframes dsh-mobile-photo-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .dsh-mobile-photo-spin { animation: none; } }
.dsh-mobile-photo-input {
  position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
  border: 0; overflow: hidden; clip: rect(0 0 0 0); clip-path: inset(50%);
  white-space: nowrap; opacity: 0; pointer-events: none;
}
`

    function PhotoIcon({ working }) {
      if (working) {
        return h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, 'aria-hidden': true, focusable: 'false', className: 'dsh-mobile-photo-spin' },
          h('circle', { cx: 12, cy: 12, r: 8.5, fill: 'none', stroke: 'currentColor', strokeWidth: 2, opacity: 0.25 }),
          h('path', { d: 'M12 3.5a8.5 8.5 0 0 1 8.5 8.5', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' }))
      }
      return h('svg', { viewBox: '0 0 24 24', width: 16, height: 16, 'aria-hidden': true, focusable: 'false' },
        h('rect', { x: 3, y: 4.5, width: 18, height: 15, rx: 3, fill: 'none', stroke: 'currentColor', strokeWidth: 1.7 }),
        h('circle', { cx: 8, cy: 9.5, r: 1.5, fill: 'currentColor' }),
        h('path', { d: 'm4.5 17 4.8-4.4 3.6 3.2 2.4-2.2L19.5 17', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' }))
    }

    function normalizeLimitText(value) {
      if (!Number.isFinite(value)) return undefined
      return byteText(value)
    }

    return {
      inject: ['slots', 'uiResponsive', 'sessions', 'conversation'],
      apply(ctx) {
        const conversation = ctx.conversation
        if (
          conversation === undefined
          || typeof conversation.createDrafts !== 'function'
          || typeof conversation.releaseDraftAttachments !== 'function'
          || typeof conversation.input?.for !== 'function'
          || typeof ctx.sessions?.binding !== 'function'
        ) {
          console.warn('[mobile-photo] required DSH draft-attachment API is unavailable; the button stays hidden')
          return
        }

        function runtimeFor(sessionId) {
          const binding = ctx.sessions.binding(sessionId)
          if (binding === undefined) return undefined
          return { binding, input: conversation.input.for(binding.ctx) }
        }

        function notice(runtime, text) {
          if (runtime !== undefined && typeof runtime.input?.notify === 'function') runtime.input.notify('error', text)
        }

        function releaseDrafts(drafts) {
          try {
            conversation.releaseDraftAttachments(drafts)
          } catch (error) {
            console.warn('[mobile-photo] failed to release rejected drafts', error)
          }
        }

        function limitRefusal(runtime, state, files, limits) {
          if (limits === undefined || limits === null) return undefined
          const mediaTypes = Array.isArray(limits.mediaTypes) && limits.mediaTypes.length > 0 ? limits.mediaTypes : SUPPORTED
          if (files.some(file => !mediaTypes.includes(file.type))) return COPY.unsupported
          if (Number.isFinite(limits.maxImagesPerMessage) && limits.maxImagesPerMessage > 0) {
            const current = typeof conversation.resolveDraftAttachments === 'function'
              ? conversation.resolveDraftAttachments(state.attachmentIds ?? [])
              : []
            const images = current.filter(attachment => attachment.kind === 'image')
            if (images.length + files.length > limits.maxImagesPerMessage) {
              return `一条消息最多可以添加 ${limits.maxImagesPerMessage} 张图片。`
            }
          }
          if (Number.isFinite(limits.maxImageBytes) && limits.maxImageBytes > 0
            && files.some(file => file.size > limits.maxImageBytes)) {
            return `每张图片不能超过 ${normalizeLimitText(limits.maxImageBytes)}。`
          }
          if (Number.isFinite(limits.maxMessageImageBytes) && limits.maxMessageImageBytes > 0) {
            const current = typeof conversation.resolveDraftAttachments === 'function'
              ? conversation.resolveDraftAttachments(state.attachmentIds ?? [])
              : []
            const existingBytes = current.filter(attachment => attachment.kind === 'image')
              .reduce((sum, attachment) => sum + (Number.isFinite(attachment.file?.size) ? attachment.file.size : 0), 0)
            const incomingBytes = files.reduce((sum, file) => sum + file.size, 0)
            if (existingBytes + incomingBytes > limits.maxMessageImageBytes) {
              return `图片总大小不能超过 ${normalizeLimitText(limits.maxMessageImageBytes)}。`
            }
          }
          return undefined
        }

        function canAddNow(runtime) {
          if (runtime === undefined) return false
          const { binding, input } = runtime
          if (ctx.sessions.binding(binding.sessionId) !== binding) return false
          if (typeof input.canPickFiles === 'function' && !input.canPickFiles()) return false
          const state = input.state?.getSnapshot?.()
          if (state === undefined || FROZEN_PHASES.has(state.phase)) return false
          const session = binding.session.getSnapshot()
          if (session.removed) return false
          if (session.subagent !== null && session.subagent?.address?.mode !== 'continuable') return false
          return true
        }

        function MobilePhotoButton({
          sessionId, useMobile, useMediaQuery, useInput, useSession, useAccess, useProjection,
        }) {
          const uaMobile = useMobile()
          const narrowTouch = useMediaQuery(PHONE_VIEWPORT)
          const mobile = uaMobile || narrowTouch
          const inputState = useInput(state => state)
          const removed = useSession(session => session.removed) ?? false
          const subagent = useSession(session => session.subagent) ?? null
          const uploadDenied = useAccess('fileUploads/upload') === false
          const limits = useProjection('imageLimits')
          const [working, setWorking] = useState(false)
          const fileInput = useRef(null)

          const onChange = useCallback(async (event) => {
            const picked = Array.from(event.currentTarget.files ?? [])
            event.currentTarget.value = ''
            if (picked.length === 0 || working) return
            setWorking(true)
            let runtime = runtimeFor(sessionId)
            try {
              const files = []
              for (const file of picked) {
                try {
                  files.push(await normalizeImage(file))
                } catch (error) {
                  const text = error instanceof PickedFileError ? error.message : COPY.failed
                  console.warn('[mobile-photo] picked file rejected', error)
                  notice(runtime ?? runtimeFor(sessionId), text)
                }
              }
              if (files.length === 0) return
              runtime = runtimeFor(sessionId)
              if (!canAddNow(runtime)) {
                notice(runtime, COPY.unavailable)
                return
              }
              const state = runtime.input.state.getSnapshot()
              const refusal = limitRefusal(runtime, state, files, limits)
              if (refusal !== undefined) {
                notice(runtime, refusal)
                return
              }
              const session = runtime.binding.session.getSnapshot()
              const ordinary = session.subagent === null
              let drafts
              try {
                drafts = conversation.createDrafts(sessionId, files, ordinary)
              } catch (error) {
                console.warn('[mobile-photo] createDrafts failed', error)
                notice(runtime, COPY.failed)
                return
              }
              if (!Array.isArray(drafts) || drafts.length === 0) return
              if (!runtime.input.addAttachments(drafts.map(draft => draft.id))) {
                releaseDrafts(drafts)
                notice(runtime, COPY.unavailable)
              }
            } catch (error) {
              console.warn('[mobile-photo] adding picked images failed', error)
              notice(runtime ?? runtimeFor(sessionId), COPY.failed)
            } finally {
              setWorking(false)
            }
          }, [sessionId, working, limits])

          if (!mobile) return null

          const continuable = subagent !== null && subagent?.address?.mode === 'continuable'
          const disabled = working || removed || uploadDenied || (subagent !== null && !continuable)
            || inputState === undefined || FROZEN_PHASES.has(inputState.phase)

          const openPicker = () => {
            if (disabled) return
            const runtime = runtimeFor(sessionId)
            if (!canAddNow(runtime)) {
              notice(runtime, COPY.unavailable)
              return
            }
            fileInput.current?.click()
          }

          return h(React.Fragment, null,
            h('style', null, CSS),
            h('span', { className: 'dsh-mobile-photo-wrap' },
              h('button', {
                type: 'button',
                className: 'dsh-mobile-photo',
                'aria-label': COPY.label,
                'aria-busy': working ? 'true' : undefined,
                title: '从相册选择图片',
                disabled,
                onClick: openPicker,
              }, h(PhotoIcon, { working }), h('span', null, COPY.label)),
              h('input', {
                ref: fileInput,
                className: 'dsh-mobile-photo-input',
                type: 'file',
                accept: 'image/*',
                multiple: true,
                disabled,
                tabIndex: -1,
                'aria-hidden': 'true',
                onChange,
              })))
        }

        ctx.slots.inject(SLOT, () => ctx.slots.register({
          name: SLOT,
          id: PLUGIN_ID,
          order: 20,
        }, MobilePhotoButton))
      },
    }
  },
})
