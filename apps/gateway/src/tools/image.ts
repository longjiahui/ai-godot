/**
 * 图像载荷 lift SSOT：快照 / sand3d 预览结果中的 image{data,mediaType} → 双驾驶者交付形状。
 * 契约：工具结果 data.image = { data: canonical base64 PNG, mediaType: 'image/png' }；
 * 本模块是「载荷合法性判定 + 两面投影」的唯一手写来源：
 *   - MCP face（mcp-server.ts）：lift 为 MCP image content block（text + image，mimeType 命名）；
 *   - chat face（壳 gateway-tools.ts 经 ./image 导入）：Cline SDK Form A parts
 *     （{type:'image', data, mediaType} —— 字段名 data+mediaType 是 llms 层识别形态，
 *     误用 AgentImagePart 风格 {image: dataUrl} 会整包退化为 base64 文本）。
 * 校验 fail-closed 对齐 DSH 宿主（MIME 白名单 + canonical base64）：不合法不 lift，
 * 载荷按文本原样回退（模型仍可见路径与元数据，图像缺失显式可见，不静默）。
 */

export interface SnapshotImage {
  readonly data: string
  readonly mediaType: 'image/png'
}

/** Chat tool result part（Cline SDK Form A 形态）。 */
export type ChatToolPart = { type: 'text'; text: string } | { type: 'image'; data: string; mediaType: string }

const CANONICAL_B64_RE = /^[A-Za-z0-9+/]+={0,2}$/

/** canonical base64（长度 4 对齐 + 字符集 + 规范 padding；与壳 images.ts 同规则族）。 */
export function isCanonicalBase64(v: string): boolean {
  return v.length >= 4 && v.length % 4 === 0 && CANONICAL_B64_RE.test(v)
}

/** 从工具结果 data 收窄合法 image 载荷；缺失/非法 → null（调用方按文本回退，不抛）。 */
export function extractImage(data: unknown): SnapshotImage | null {
  if (typeof data !== 'object' || data === null) return null
  const image: unknown = (data as Record<string, unknown>)['image']
  if (typeof image !== 'object' || image === null) return null
  const o = image as Record<string, unknown>
  const d: unknown = o['data']
  if (typeof d !== 'string' || o['mediaType'] !== 'image/png') return null
  if (!isCanonicalBase64(d)) return null
  return { data: d, mediaType: 'image/png' }
}

/** image.data 摘除后的文本投影（避免信封文本与 image block 双份大载荷）。 */
export function dataForText(data: unknown): unknown {
  if (typeof data !== 'object' || data === null) return data
  const clone: Record<string, unknown> = { ...(data as Record<string, unknown>) }
  const image: unknown = clone['image']
  if (typeof image === 'object' && image !== null) {
    clone['image'] = { ...(image as Record<string, unknown>), data: '<base64 PNG 已随 image content block 附带>' }
  }
  return clone
}

/**
 * MCP face content：无合法 image → 纯 text（原信封文本）；有 → text（c:0 + 载荷摘除重建，
 * 防信封文本与 image block 双份大载荷）+ image block（MCP 命名 mimeType）。
 */
export function toMcpContentBlocks(
  payloadText: string,
  data: unknown
): Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> {
  const image = extractImage(data)
  if (image === null) return [{ type: 'text', text: payloadText }]
  return [
    { type: 'text', text: JSON.stringify({ c: 0, data: dataForText(data) }) },
    { type: 'image', data: image.data, mimeType: image.mediaType }
  ]
}

/**
 * chat face parts（壳侧 createTool execute 返回值）：有合法 image → Form A parts 数组
 * （text 携带 {output: 载荷摘除} 保持既有输出形状）；无 → null（调用方走原 output 路径）。
 */
export function toChatToolParts(data: unknown): ChatToolPart[] | null {
  const image = extractImage(data)
  if (image === null) return null
  return [
    { type: 'text', text: JSON.stringify({ output: dataForText(data) }) },
    { type: 'image', data: image.data, mediaType: image.mediaType }
  ]
}
