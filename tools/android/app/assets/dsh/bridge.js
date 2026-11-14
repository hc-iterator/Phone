// bridge.js —— 注入到 DSH 前端页面，把 /api 请求转交给原生通道
// 原生侧通过 window.ClawsNative.rpc(method, url, bodyJson) 返回 Promise<string>
(function () {
  if (window.__clawsBridgeInstalled) return
  window.__clawsBridgeInstalled = true

  const native = window.ClawsNative
  const origFetch = window.fetch ? window.fetch.bind(window) : null

  function isApi(url) {
    try {
      const u = new URL(url, location.href)
      return u.pathname.startsWith('/api/') || u.pathname.startsWith('/api')
    } catch {
      return false
    }
  }

  function toJsonResponse(text, status) {
    const body = text == null ? '' : String(text)
    return new Response(body, {
      status: status || 200,
      headers: { 'content-type': 'application/json' },
    })
  }

  window.fetch = function (input, init) {
    let url = typeof input === 'string' ? input : (input && input.url) || ''
    if (!native || !isApi(url)) {
      return origFetch ? origFetch(input, init) : Promise.reject(new Error('fetch 不可用'))
    }
    const method = (init && init.method) || (input && input.method) || 'GET'
    let body = ''
    try {
      if (init && init.body) body = String(init.body)
    } catch { /* 忽略不可读 body */ }
    const id = 'r' + Math.random().toString(36).slice(2)
    const pending = (window.__clawsRpcPending = window.__clawsRpcPending || {})
    return new Promise((resolve) => {
      pending[id] = resolve
      try {
        native.rpc(id, method, url, body)
      } catch (e) {
        delete pending[id]
        resolve(JSON.stringify({ error: String(e) }))
      }
    }).then((payload) => toJsonResponse(payload))
  }

  // 原生回填
  window.__clawsRpcDone = function (id, text) {
    const pending = window.__clawsRpcPending || {}
    const fn = pending[id]
    if (fn) { delete pending[id]; fn(text == null ? '' : String(text)) }
  }

  // WebSocket 拦截：DSH 的 /api/remote.mux
  const OrigWS = window.WebSocket
  function FakeWS(url, protocols) {
    this.url = url
    this.readyState = 0
    this.onopen = null
    this.onmessage = null
    this.onclose = null
    this.onerror = null
    const self = this
    if (native && String(url).indexOf('/api/remote.mux') >= 0) {
      this._id = 'm' + Math.random().toString(36).slice(2)
      try { native.openMux(this._id) } catch (e) { }
      setTimeout(() => { self.readyState = 1; self.onopen && self.onopen({}) }, 0)
      this.send = (data) => { try { native.muxSend(self._id, String(data)) } catch (e) { } }
      this.close = () => { try { native.muxClose(self._id) } catch (e) { } ; self.readyState = 3 }
      window.__muxDeliver = window.__muxDeliver || {}
      window.__muxDeliver[this._id] = (text) => {
        self.onmessage && self.onmessage({ data: text })
      }
      return
    }
    return new OrigWS(url, protocols)
  }
  FakeWS.prototype.constructor = FakeWS
  FakeWS.CONNECTING = 0; FakeWS.OPEN = 1; FakeWS.CLOSING = 2; FakeWS.CLOSED = 3
  window.WebSocket = FakeWS

  // 原生推入 mux 数据 / 普通消息
  window.__clawsMuxData = function (id, text) {
    const fn = window.__muxDeliver && window.__muxDeliver[id]
    if (fn) fn(text)
  }

  console.log('[claws-bridge] installed')
})();


