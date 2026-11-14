r"""kimi_read.py —— 用 Kimi 的 API 直接读图（绕过 DSH 的子智能体通道）

为什么需要：本会话派 kimi 子智能体一路失败（新对话却完全可用），
而 Kimi 的 HTTP API 实测 200 正常 ⇒ 直接打 API 更省事、也更好控。

用法：
  python kimi_read.py <图片> [--prompt "…"] [--max-tokens 1200] [--width 1500]

环境：从 C:\固态盘秘钥\.dsh\.credentials.yaml 里取 KIMI_CODING_API_KEY。
输出：模型回复正文到 stdout；失败时打印 HTTP 状态与原始响应前 400 字。
"""
import base64
import json
import os
import re
import sys
import time
import urllib.request

import cv2
import numpy as np

CRED = r"C:\固态盘秘钥\.dsh\.credentials.yaml"
ENDPOINT = "https://api.moonshot.cn/v1/chat/completions"
MODEL = "kimi-k2.7-code"

DEFAULT_PROMPT = (
    "这是一页中文手写稿的局部。请逐行转录成文字：\n"
    "1) 只输出转录结果，不要解释、不要加总结；\n"
    "2) 按原稿行序，一行原文一行输出；\n"
    "3) 认不准的字写成 〔？〕，看不清的整行写 〔整行不清〕，**绝对不要猜**；\n"
    "4) 红色批注用 **...** 包起来；\n"
    "5) 保留编号（如 1. / 2. / ③）和箭头符号。"
)


def api_key():
    raw = open(CRED, "r", encoding="utf-8", errors="replace").read()
    m = re.search(r"KIMI_CODING_API_KEY[\s\S]{0,80}?((?:sk|ak)[-_A-Za-z0-9]{16,})", raw)
    if not m:
        raise SystemExit("KIAM-KEY-NOT-FOUND")
    return m.group(1)


def encode(path, width):
    img = cv2.imdecode(np.fromfile(path, dtype=np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise SystemExit("SOURCE-UNREADABLE " + path)
    h, w = img.shape[:2]
    if w > width:
        sc = width / float(w)
        img = cv2.resize(img, None, fx=sc, fy=sc, interpolation=cv2.INTER_AREA)
    ok, buf = cv2.imencode(".jpg", img, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
    if not ok:
        raise SystemExit("ENCODE-FAILED")
    return base64.b64encode(buf.tobytes()).decode(), buf.size


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    path = sys.argv[1]
    prompt = DEFAULT_PROMPT
    max_tokens = 1200
    width = 1500
    args = sys.argv[2:]
    for i, a in enumerate(args):
        if a == "--prompt":
            prompt = args[i + 1]
        elif a == "--max-tokens":
            max_tokens = int(args[i + 1])
        elif a == "--width":
            width = int(args[i + 1])

    b64, nbytes = encode(path, width)
    body = {
        "model": MODEL,
        "max_tokens": max_tokens,
        "temperature": 1,   # 该模型只接受 temperature=1，传别的会 400
        "messages": [{
            "role": "user",
            "content": [
                {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64," + b64}},
                {"type": "text", "text": prompt},
            ],
        }],
    }
    req = urllib.request.Request(
        ENDPOINT,
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json",
                 "Authorization": "Bearer " + api_key()},
        method="POST",
    )
    print("REQ image=%s jpeg=%d B model=%s" % (os.path.basename(path), nbytes, MODEL), file=sys.stderr)
    data = None
    last = ""
    for attempt in range(1, 5):
        try:
            with urllib.request.urlopen(req, timeout=180) as r:
                data = json.loads(r.read().decode())
            break
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", "replace")
            last = "HTTP %s %s" % (e.code, body[:200])
            # 429 = 组织并发/频率上限（实测 "max organization concurrency: 1"）
            # ⇒ 必须串行 + 退避重试；并行跑两个任务会互相撞死
            if e.code in (429, 503):
                time.sleep(3 * attempt)
                continue
            print("HTTP %s" % e.code)
            print(body[:400])
            return 4
        except Exception as e:  # noqa: BLE001
            last = "REQUEST-FAILED %r" % e
            time.sleep(2 * attempt)
    if data is None:
        print(last or "REQUEST-FAILED after retries")
        return 5

    msg = data["choices"][0]["message"]
    out = (msg.get("content") or "").strip()
    reasoning = msg.get("reasoning_content")
    if reasoning:
        print("REASONING-CHARS=%d" % len(reasoning), file=sys.stderr)
    u = data.get("usage", {})
    print("USAGE prompt=%s completion=%s total=%s" % (u.get("prompt_tokens"), u.get("completion_tokens"), u.get("total_tokens")), file=sys.stderr)
    print(out)
    return 0


if __name__ == "__main__":
    sys.exit(main())

