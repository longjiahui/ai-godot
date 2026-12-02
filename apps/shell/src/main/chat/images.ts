/**
 * chat 图片附件归一化（纯函数 + readFile 注入，vitest 锁定）：
 * ChatSendImage（IPC 载荷附件）→ AgentImagePart（SDK 消息 part，统一 dataUrl string 形态）。
 *
 * 设计要点：
 * - 形态统一 dataUrl：自带 mediaType、经 SDK（@cline/llms）data URL 校验路径完备；
 *   Uint8Array/ArrayBuffer 经 JSON 快照序列化会损坏（restore 后不可用），禁用。
 * - 嗅探权威：magic bytes 判定实际格式（PNG/JPEG/GIF/WEBP 签名），与声明 mediaType 不符即拒
 *   （防扩展名伪造）；两家入口（path 读盘 / dataUrl 解码）同规则。
 * - fail-fast 前置：SDK 对超限图片是「静默占位文本」降级（run 不中断、模型看不到图），与
 *   fail-fast 冲突——main 在构造 AgentMessage 前按 CHAT_IMAGE_LIMITS（shared/ipc SSOT）预检拦截。
 * - 限额对齐 SDK 实测值：编码后 5MB / 解码后 6MB（providers.js k1/ke）；累计 8MB 由 SDK
 *   每请求统计（历史图片多时部分被占位替换属已知取舍，见 docs/specs/clineSDK.md）。
 */

import type { AgentMessagePart } from '@cline/agents'
import { CHAT_IMAGE_LIMITS, isChatImageMime, type ChatImageMime, type ChatSendImage } from '../../shared/ipc'
import { ServiceError } from '../errors'

/** AgentImagePart 从 SDK 消息 part 联合类型派生（0.2.2 未直接导出该名字，禁止手写重复定义）。 */
type AgentImagePart = Extract<AgentMessagePart, { type: 'image' }>

export interface NormalizedImages {
  parts: AgentImagePart[]
  /** 与 parts 顺序对齐的附件名（UI 回显；进 AgentMessage.metadata.imageNames）。 */
  names: string[]
}

/** 文件系统注入（生产 node:fs/promises readFile；单测临时目录隔离）。 */
export interface ImageFs {
  readFile: (path: string) => Promise<Buffer>
}

/** data URL 形态（严格：白名单 MIME + canonical base64 字符集）。 */
const DATA_URL_RE = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/

/** magic bytes 嗅探（PNG/JPEG/GIF/WEBP 签名）；未知/过短 → null。 */
export function sniffImageMime(buf: Uint8Array): ChatImageMime | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return 'image/png'
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg'
  }
  // GIF87a / GIF89a
  if (buf.length >= 6 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38 && (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61) {
    return 'image/gif'
  }
  // RIFF....WEBP
  if (buf.length >= 12 && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50) {
    return 'image/webp'
  }
  return null
}

/** 字节限额校验（encoded = base64 字符数；decoded = 解码字节数）。 */
function assertImageSize(encodedBytes: number, decodedBytes: number, name: string): void {
  if (encodedBytes > CHAT_IMAGE_LIMITS.maxEncodedBytes) {
    throw new ServiceError('E_CHAT_IMAGE_SIZE', `图片「${name}」超过大小上限（base64 编码后 ${CHAT_IMAGE_LIMITS.maxEncodedBytes} 字节 ≈ 3.7MB 原图），请压缩后重试`)
  }
  if (decodedBytes > CHAT_IMAGE_LIMITS.maxDecodedBytes) {
    throw new ServiceError('E_CHAT_IMAGE_SIZE', `图片「${name}」超过解码大小上限（${CHAT_IMAGE_LIMITS.maxDecodedBytes} 字节）`)
  }
}

/** 二进制 → 嗅探权威 MIME（与声明不符拒绝）→ 限额校验 → dataUrl part。 */
function partOfBuffer(buf: Buffer, declared: ChatImageMime, name: string): AgentImagePart {
  const sniffed = sniffImageMime(buf)
  if (sniffed === null) {
    throw new ServiceError('E_CHAT_IMAGE_TYPE', `图片「${name}」无法识别（不支持该格式；仅支持 PNG/JPEG/GIF/WEBP）`)
  }
  if (sniffed !== declared) {
    throw new ServiceError('E_CHAT_IMAGE_TYPE', `图片「${name}」实际格式与声明不符（声明 ${declared}，实际 ${sniffed}）`)
  }
  const base64 = buf.toString('base64')
  assertImageSize(base64.length, buf.length, name)
  return { type: 'image', image: `data:${sniffed};base64,${base64}`, mediaType: sniffed }
}

/**
 * 归一化 chat:send 附件 → AgentImagePart[]（顺序保持，names 对齐）。
 * 数量/类型/大小/格式任一不合法 → ServiceError（E_CHAT_IMAGE_*，结构化拒绝）。
 */
export async function normalizeSendImages(images: readonly ChatSendImage[], fs: ImageFs): Promise<NormalizedImages> {
  if (images.length === 0) return { parts: [], names: [] }
  if (images.length > CHAT_IMAGE_LIMITS.maxCount) {
    throw new ServiceError('E_CHAT_IMAGE_COUNT', `图片附件最多 ${CHAT_IMAGE_LIMITS.maxCount} 张（当前 ${images.length} 张）`)
  }
  const parts: AgentImagePart[] = []
  const names: string[] = []
  for (const img of images) {
    if ('path' in img) {
      let buf: Buffer
      try {
        buf = await fs.readFile(img.path)
      } catch (e) {
        throw new ServiceError('E_CHAT_IMAGE_READ', `图片「${img.name}」读取失败（文件已被移动或删除？）: ${e instanceof Error ? e.message : String(e)}`)
      }
      parts.push(partOfBuffer(buf, img.mediaType, img.name))
    } else {
      const m = DATA_URL_RE.exec(img.dataUrl)
      if (m === null) {
        throw new ServiceError('E_CHAT_IMAGE_BAD_DATA_URL', `图片「${img.name}」的 data URL 非法（须为 data:image/(png|jpeg|gif|webp);base64,… 形态）`)
      }
      const declaredRaw = m[1]
      const raw = m[2]
      // 理论不可达（regex 两组均非可选）；防御形态异常
      if (declaredRaw === undefined || raw === undefined) {
        throw new ServiceError('E_CHAT_IMAGE_BAD_DATA_URL', `图片「${img.name}」的 data URL 捕获组缺失`)
      }
      const declared = declaredRaw as ChatImageMime
      // strict base64：解码后重编码必须逐字节还原（拦非法字符与非规范 padding）
      const buf = Buffer.from(raw, 'base64')
      if (buf.length === 0 || buf.toString('base64') !== raw) {
        throw new ServiceError('E_CHAT_IMAGE_BAD_DATA_URL', `图片「${img.name}」的 base64 数据非法`)
      }
      parts.push(partOfBuffer(buf, declared, img.name))
    }
    names.push(img.name)
  }
  return { parts, names }
}

/** mediaType 收窄（快照投影防御用：构造侧恒白名单，此处仅防御历史/异常形态）。 */
export function coerceImageMime(v: unknown): ChatImageMime | null {
  return isChatImageMime(v) ? v : null
}
