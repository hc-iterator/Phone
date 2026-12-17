// pre-polyfill.js —— 给 Chrome 80 补上它没有的现代 API
// 语法由 esbuild 降级，运行时 API 只能靠这里补。
(function () {
  'use strict';

  // Element.replaceChildren（Chrome 86+）
  if (!Element.prototype.replaceChildren) {
    Element.prototype.replaceChildren = function () {
      while (this.firstChild) this.removeChild(this.firstChild);
      for (var i = 0; i < arguments.length; i++) {
        var n = arguments[i];
        if (n == null) continue;
        this.appendChild(n.nodeType ? n : document.createTextNode(String(n)));
      }
    };
  }
  if (!Document.prototype.replaceChildren) {
    Document.prototype.replaceChildren = Element.prototype.replaceChildren;
  }
  if (!DocumentFragment.prototype.replaceChildren) {
    DocumentFragment.prototype.replaceChildren = Element.prototype.replaceChildren;
  }

  // Element.replaceWith / append / prepend（老版本可能没有）
  if (!Element.prototype.replaceWith) {
    Element.prototype.replaceWith = function () {
      var parent = this.parentNode;
      if (!parent) return;
      var frag = document.createDocumentFragment();
      for (var i = 0; i < arguments.length; i++) {
        var n = arguments[i];
        frag.appendChild(n && n.nodeType ? n : document.createTextNode(String(n)));
      }
      parent.replaceChild(frag, this);
    };
  }
  if (!Element.prototype.append) {
    Element.prototype.append = function () {
      for (var i = 0; i < arguments.length; i++) {
        var n = arguments[i];
        this.appendChild(n && n.nodeType ? n : document.createTextNode(String(n)));
      }
    };
  }
  if (!Element.prototype.prepend) {
    Element.prototype.prepend = function () {
      var first = this.firstChild;
      for (var i = 0; i < arguments.length; i++) {
        var n = arguments[i];
        this.insertBefore(n && n.nodeType ? n : document.createTextNode(String(n)), first);
      }
    };
  }

  // Array/String .at（Chrome 92+）
  if (!Array.prototype.at) {
    Array.prototype.at = function (i) {
      i = Math.trunc(i) || 0;
      if (i < 0) i += this.length;
      return this[i];
    };
  }
  if (!String.prototype.at) {
    String.prototype.at = function (i) {
      i = Math.trunc(i) || 0;
      if (i < 0) i += this.length;
      return this[i];
    };
  }

  // Object.hasOwn（Chrome 93+）
  if (!Object.hasOwn) {
    Object.hasOwn = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };
  }

  // Array.findLast / findLastIndex（Chrome 97+）
  if (!Array.prototype.findLast) {
    Array.prototype.findLast = function (fn, t) {
      for (var i = this.length - 1; i >= 0; i--) if (fn.call(t, this[i], i, this)) return this[i];
      return undefined;
    };
  }
  if (!Array.prototype.findLastIndex) {
    Array.prototype.findLastIndex = function (fn, t) {
      for (var i = this.length - 1; i >= 0; i--) if (fn.call(t, this[i], i, this)) return i;
      return -1;
    };
  }

  // structuredClone（Chrome 98+）—— 先用 JSON 深拷贝顶上
  if (!window.structuredClone) {
    window.structuredClone = function (v) {
      if (v === undefined || v === null) return v;
      try { return JSON.parse(JSON.stringify(v)); } catch (e) { return v; }
    };
  }

  // crypto.randomUUID（Chrome 92+）
  if (window.crypto && !window.crypto.randomUUID) {
    window.crypto.randomUUID = function () {
      var b = new Uint8Array(16);
      window.crypto.getRandomValues(b);
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      var h = [];
      for (var i = 0; i < 16; i++) h.push((b[i] + 0x100).toString(16).slice(1));
      return h.slice(0, 4).join('') + '-' + h.slice(4, 6).join('') + '-' + h.slice(6, 8).join('') +
             '-' + h.slice(8, 10).join('') + '-' + h.slice(10, 16).join('');
    };
  }

  // Promise.any（Chrome 85+）
  if (!Promise.any) {
    Promise.any = function (list) {
      return new Promise(function (resolve, reject) {
        var arr = Array.from(list || []);
        var errs = new Array(arr.length);
        var left = arr.length;
        if (!left) return reject(new Error('All promises were rejected'));
        arr.forEach(function (p, i) {
          Promise.resolve(p).then(resolve, function (e) { errs[i] = e; if (--left === 0) reject(new Error('All promises were rejected')); });
        });
      });
    };
  }


  // WeakRef / FinalizationRegistry（Chrome 84+）——引擎能力，JS 无法真实现，
  // 但可以用「永不回收」的替身顶住：对象不释放而已，本地页面完全够用。
  if (typeof WeakRef === 'undefined') {
    window.WeakRef = function (target) {
      this._ref = target;
    };
    window.WeakRef.prototype.deref = function () { return this._ref; };
  }
  if (typeof FinalizationRegistry === 'undefined') {
    window.FinalizationRegistry = function () {};
    window.FinalizationRegistry.prototype.register = function () {};
    window.FinalizationRegistry.prototype.unregister = function () {};
  }

  // Promise.withResolvers（Chrome 119+）—— DSH 的 boot 脚本会用到
  if (!Promise.withResolvers) {
    Promise.withResolvers = function () {
      var resolve, reject;
      var promise = new Promise(function (res, rej) { resolve = res; reject = rej; });
      return { promise: promise, resolve: resolve, reject: reject };
    };
  }

  // AbortSignal.any（Chrome 116+）
  if (typeof AbortSignal !== 'undefined' && !AbortSignal.any) {
    AbortSignal.any = function (signals) {
      var ctrl = new AbortController();
      function onAbort() { ctrl.abort(); }
      for (var i = 0; i < signals.length; i++) {
        if (signals[i].aborted) { onAbort(); break; }
        signals[i].addEventListener('abort', onAbort);
      }
      return ctrl.signal;
    };
  }

  // Intl.Segmenter（Chrome 87+）——按字/词切分，简化实现够聊天输入用
  if (typeof Intl !== 'undefined' && !Intl.Segmenter) {
    Intl.Segmenter = function (locale, options) {
      var granularity = (options && options.granularity) || 'grapheme';
      this.resolvedOptions = function () { return { locale: locale || 'zh', granularity: granularity }; };
      this.segment = function (input) {
        var s = String(input == null ? '' : input);
        var parts = [];
        var i = 0;
        if (granularity === 'word') {
          // 粗略分词：连续字母数字算一个词，其余按单字
          var re = /[A-Za-z0-9_\u00C0-\u024F]+|[\s\S]/g;
          var m;
          while ((m = re.exec(s)) !== null) {
            parts.push({ segment: m[0], index: m.index, input: s, isWordLike: /[A-Za-z0-9_]/.test(m[0].charAt(0)) });
          }
        } else {
          for (var k = 0; k < s.length; k++) parts.push({ segment: s.charAt(k), index: k, input: s, isWordLike: true });
        }
        var idx = 0;
        return {
          next: function () {
            return idx < parts.length ? { value: parts[idx++], done: false } : { value: undefined, done: true };
          },
          [Symbol.iterator]: function () { return this; }
        };
      };
    };
  }

  // String.replaceAll（Chrome 85+）—— 无条件覆盖，避免宿主环境残留半成品
  String.prototype.replaceAll = function (search, replacement) {
    var s = String(this);
    if (search instanceof RegExp) {
      if (!search.global) throw new TypeError('replaceAll must be called with a global RegExp');
      return s.replace(search, replacement);
    }
    return s.split(String(search)).join(String(replacement));
  };

  // Object.fromEntries（Chrome 73+，兜底）
  if (!Object.fromEntries) {
    Object.fromEntries = function (entries) {
      var o = {};
      var it = entries[Symbol.iterator]();
      for (var r = it.next(); !r.done; r = it.next()) { o[r.value[0]] = r.value[1]; }
      return o;
    };
  }

  // Array.prototype.flat / flatMap（Chrome 69+，兜底）
  if (!Array.prototype.flat) {
    Array.prototype.flat = function (depth) {
      var d = depth === undefined ? 1 : Math.floor(depth);
      var out = [];
      (function walk(arr, n) {
        for (var i = 0; i < arr.length; i++) {
          if (Array.isArray(arr[i]) && n > 0) walk(arr[i], n - 1);
          else out.push(arr[i]);
        }
      })(this, d);
      return out;
    };
  }

  // AbortSignal.prototype.throwIfAborted（Chrome 100+）—— DSH 的 API 调用会用
  if (typeof AbortSignal !== 'undefined' && !AbortSignal.prototype.throwIfAborted) {
    AbortSignal.prototype.throwIfAborted = function () {
      if (this.aborted) throw this.reason;
    };
  }

  // ES2023 不可变数组方法（Chrome 110+）
  if (!Array.prototype.toSorted) {
    Array.prototype.toSorted = function (fn) { return this.slice().sort(fn); };
  }
  if (!Array.prototype.toReversed) {
    Array.prototype.toReversed = function () { return this.slice().reverse(); };
  }
  if (!Array.prototype.toSpliced) {
    Array.prototype.toSpliced = function () {
      var a = this.slice();
      a.splice.apply(a, arguments);
      return a;
    };
  }
  if (!Array.prototype.with) {
    Array.prototype.with = function (i, v) {
      var a = this.slice();
      a[i < 0 ? a.length + i : i] = v;
      return a;
    };
  }
  if (!Object.groupBy) {
    Object.groupBy = function (items, fn) {
      var out = {};
      var i = 0;
      for (var it of items) {
        var k = fn(it, i++);
        (out[k] = out[k] || []).push(it);
      }
      return out;
    };
  }
  if (!Map.groupBy) {
    Map.groupBy = function (items, fn) {
      var out = new Map();
      var i = 0;
      for (var it of items) {
        var k = fn(it, i++);
        if (!out.has(k)) out.set(k, []);
        out.get(k).push(it);
      }
      return out;
    };
  }
  // globalThis 兜底
  if (!window.globalThis) window.globalThis = window;

  console.log('[polyfill self-check] replaceAll=' + (typeof String.prototype.replaceAll) + ' Segmenter=' + (typeof Intl.Segmenter) + ' WeakRef=' + (typeof WeakRef));
})();









// 2026-12-17 老 WebView 83 补丁：Object.hasOwn / replaceChildren / at
if (!Object.hasOwn) Object.hasOwn = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };
if (!Array.prototype.at) Array.prototype.at = function (n) { n = Math.trunc(n) || 0; if (n < 0) n += this.length; return this[n]; };
if (!String.prototype.at) String.prototype.at = function (n) { n = Math.trunc(n) || 0; if (n < 0) n += this.length; return this[n]; };
(function () {
  function rc() { while (this.firstChild) this.removeChild(this.firstChild); for (var i = 0; i < arguments.length; i++) { var a = arguments[i]; this.appendChild(typeof a === 'string' ? document.createTextNode(a) : a); } }
  try { if (!Element.prototype.replaceChildren) Element.prototype.replaceChildren = rc; } catch (e) {}
  try { if (window.CharacterData && !CharacterData.prototype.replaceChildren) CharacterData.prototype.replaceChildren = rc; } catch (e) {}
  try { if (window.DocumentType && !DocumentType.prototype.replaceChildren) DocumentType.prototype.replaceChildren = rc; } catch (e) {}
  try { if (window.DocumentFragment && !DocumentFragment.prototype.replaceChildren) DocumentFragment.prototype.replaceChildren = rc; } catch (e) {}
})();

// 2026-12-17 ES2024: Promise.withResolvers
if (!Promise.withResolvers) Promise.withResolvers = function () { var r, j; var p = new Promise(function (a, b) { r = a; j = b; }); return { promise: p, resolve: r, reject: j }; };

