/**
 * chat 图片附件归一化测试（images.ts 纯函数，临时目录跑完必清理）：
 * - 嗅探：四种格式签名 + 未知/过短；
 * - normalizeSendImages：path 型 / dataUrl 型 happy path（四种格式）、声明与嗅探不符（伪造扩展名）、
 *   无法识别格式、数量超限、编码字节超限、dataUrl 形态非法 / base64 非规范、读盘失败、空入参；
 * - IPC 守卫：isChatSendImage（判别分支正反例）+ isChatSendPayload 的 images 分支。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { normalizeSendImages, sniffImageMime } from '../src/main/chat/images'
import { isChatSendImage, isChatSendPayload, CHAT_IMAGE_LIMITS, type ChatSendImage } from '../src/shared/ipc'

let dir: string

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'anfogame-chat-images-'))
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

/* ----------------------------- 测试图床（最小合法签名） ----------------------------- */

/** 构造带合法 magic bytes 的最小图片 buffer。 */
function imageOf(mime: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp', payload = 64): Buffer {
  const tail = Buffer.alloc(payload, 0x41)
  switch (mime) {
    case 'image/png':
      return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), tail])
    case 'image/jpeg':
      return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), tail])
    case 'image/gif':
      return Buffer.concat([Buffer.from('GIF89a', 'ascii'), tail])
    case 'image/webp':
      return Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.alloc(4, 0), Buffer.from('WEBP', 'ascii'), tail])
  }
}

const MIMES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const

const fsReal = { readFile: (p: string) => import('node:fs/promises').then((m) => m.readFile(p)) }

/* ----------------------------- 嗅探 ----------------------------- */

describe('sniffImageMime', () => {
  it.each(MIMES.map((m) => [m, m] as const))('%s 签名识别', (mime) => {
    expect(sniffImageMime(imageOf(mime, 0))).toBe(mime)
  })

  it('GIF87a 变体识别；未知/过短/空 → null', () => {
    expect(sniffImageMime(Buffer.concat([Buffer.from('GIF87a', 'ascii'), Buffer.alloc(8)]))).toBe('image/gif')
    expect(sniffImageMime(Buffer.from('not an image at all'))).toBeNull()
    expect(sniffImageMime(Buffer.from([0x89, 0x50, 0x4e]))).toBeNull()
    expect(sniffImageMime(new Uint8Array(0))).toBeNull()
    // PNG 签名后 4 字节错位（RIFF 头但非 WEBP 尾）→ null
    expect(sniffImageMime(Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.alloc(4, 0), Buffer.from('XXXX', 'ascii')]))).toBeNull()
  })
})

/* ----------------------------- normalizeSendImages ----------------------------- */

describe('normalizeSendImages（path 型 / dataUrl 型）', () => {
  it.each(MIMES.map((m) => [m, m] as const))('%s：path 型读盘 → dataUrl part + name 对齐', async (mime) => {
    const file = path.join(dir, `a.${mime.split('/')[1]}`)
    writeFileSync(file, imageOf(mime))
    const { parts, names } = await normalizeSendImages([{ path: file, mediaType: mime, name: '附图.png' }], fsReal)
    expect(parts).toHaveLength(1)
    expect(parts[0]).toMatchObject({ type: 'image', mediaType: mime })
    expect(parts[0]!.image).toMatch(new RegExp(`^data:${mime.replace('/', '\\/')};base64,[A-Za-z0-9+/=]+$`))
    expect(names).toEqual(['附图.png'])
  })

  it.each(MIMES.map((m) => [m, m] as const))('%s：dataUrl 型解码复核 → 原样回灌', async (mime) => {
    const dataUrl = `data:${mime};base64,${imageOf(mime).toString('base64')}`
    const { parts, names } = await normalizeSendImages([{ dataUrl, mediaType: mime, name: 'x' }], fsReal)
    expect(parts[0]).toMatchObject({ type: 'image', image: dataUrl, mediaType: mime })
    expect(names).toEqual(['x'])
  })

  it('多附件顺序保持；path 与 dataUrl 混排', async () => {
    const file = path.join(dir, 'a.png')
    writeFileSync(file, imageOf('image/png'))
    const dataUrl = `data:image/jpeg;base64,${imageOf('image/jpeg').toString('base64')}`
    const { parts, names } = await normalizeSendImages(
      [
        { path: file, mediaType: 'image/png', name: '一' },
        { dataUrl, mediaType: 'image/jpeg', name: '二' }
      ],
      fsReal
    )
    expect(parts.map((p) => p.mediaType)).toEqual(['image/png', 'image/jpeg'])
    expect(names).toEqual(['一', '二'])
  })

  it('空入参 → 空结果（无附件常态快捷路径）', async () => {
    expect(await normalizeSendImages([], fsReal)).toEqual({ parts: [], names: [] })
  })

  it('伪造扩展名（声明 png 实为 jpeg）→ E_CHAT_IMAGE_TYPE', async () => {
    const file = path.join(dir, 'fake.png')
    writeFileSync(file, imageOf('image/jpeg'))
    await expect(normalizeSendImages([{ path: file, mediaType: 'image/png', name: 'f' }], fsReal)).rejects.toMatchObject({
      code: 'E_CHAT_IMAGE_TYPE'
    })
  })

  it('无法识别格式（非图片字节）→ E_CHAT_IMAGE_TYPE', async () => {
    const file = path.join(dir, 'plain.png')
    writeFileSync(file, Buffer.from('hello world, definitely not an image'))
    await expect(normalizeSendImages([{ path: file, mediaType: 'image/png', name: 'p' }], fsReal)).rejects.toMatchObject({
      code: 'E_CHAT_IMAGE_TYPE'
    })
  })

  it(`数量超限（>${CHAT_IMAGE_LIMITS.maxCount}）→ E_CHAT_IMAGE_COUNT`, async () => {
    const dataUrl = `data:image/png;base64,${imageOf('image/png').toString('base64')}`
    const images: ChatSendImage[] = Array.from({ length: CHAT_IMAGE_LIMITS.maxCount + 1 }, (_, i) => ({
      dataUrl,
      mediaType: 'image/png',
      name: `n${i}`
    }))
    await expect(normalizeSendImages(images, fsReal)).rejects.toMatchObject({ code: 'E_CHAT_IMAGE_COUNT' })
  })

  it('编码字节超限 → E_CHAT_IMAGE_SIZE（解码限额由编码限额蕴含：base64=ceil(d/3)*4 ≤ 5MB ⇒ d ≤ ~3.9MB < 6MB）', async () => {
    // decoded 5,242,881 B → encoded ≈ 6,990,502 > 5,242,880（触发编码限额）
    const big = Buffer.concat([imageOf('image/png', 0), Buffer.alloc(CHAT_IMAGE_LIMITS.maxEncodedBytes, 0x42)])
    const file = path.join(dir, 'big.png')
    writeFileSync(file, big)
    await expect(normalizeSendImages([{ path: file, mediaType: 'image/png', name: 'b' }], fsReal)).rejects.toMatchObject({
      code: 'E_CHAT_IMAGE_SIZE'
    })
  })

  it('dataUrl 前缀非法 / 非白名单 MIME → E_CHAT_IMAGE_BAD_DATA_URL 或 _TYPE（守卫层已拦 MIME，此处验前缀）', async () => {
    await expect(
      normalizeSendImages([{ dataUrl: 'not-a-data-url', mediaType: 'image/png', name: 'x' }], fsReal)
    ).rejects.toMatchObject({ code: 'E_CHAT_IMAGE_BAD_DATA_URL' })
    // 守卫放行 mediaType 白名单，但 dataUrl 前缀 MIME 与声明不同 → 前缀不在白名单集合
    await expect(
      normalizeSendImages([{ dataUrl: 'data:application/pdf;base64,AAAA', mediaType: 'image/png', name: 'x' }], fsReal)
    ).rejects.toMatchObject({ code: 'E_CHAT_IMAGE_BAD_DATA_URL' })
  })

  it('base64 非规范（非法字符/截断）→ E_CHAT_IMAGE_BAD_DATA_URL', async () => {
    // 非法字符（!）混入
    await expect(
      normalizeSendImages([{ dataUrl: 'data:image/png;base64,AA!A', mediaType: 'image/png', name: 'x' }], fsReal)
    ).rejects.toMatchObject({ code: 'E_CHAT_IMAGE_BAD_DATA_URL' })
    // 截断（长度非 4 倍数 → 重编码不等）
    const valid = imageOf('image/png').toString('base64')
    await expect(
      normalizeSendImages([{ dataUrl: `data:image/png;base64,${valid.slice(0, -2)}`, mediaType: 'image/png', name: 'x' }], fsReal)
    ).rejects.toMatchObject({ code: 'E_CHAT_IMAGE_BAD_DATA_URL' })
  })

  it('读盘失败（文件不存在）→ E_CHAT_IMAGE_READ', async () => {
    await expect(
      normalizeSendImages([{ path: path.join(dir, 'missing.png'), mediaType: 'image/png', name: 'm' }], fsReal)
    ).rejects.toMatchObject({ code: 'E_CHAT_IMAGE_READ' })
  })
})

/* ----------------------------- IPC 守卫（图片分支） ----------------------------- */

describe('isChatSendImage / isChatSendPayload（images 分支）', () => {
  it('path 型与 dataUrl 型正例；字段形态反例', () => {
    expect(isChatSendImage({ path: 'C:\\a.png', mediaType: 'image/png', name: 'a' })).toBe(true)
    expect(isChatSendImage({ dataUrl: 'data:image/jpeg;base64,AAAA', mediaType: 'image/jpeg', name: 'b' })).toBe(true)
    // name 空 / mediaType 非白名单 / path 与 dataUrl 并存或双缺
    expect(isChatSendImage({ path: 'a', mediaType: 'image/png', name: '' })).toBe(false)
    expect(isChatSendImage({ path: 'a', mediaType: 'image/bmp', name: 'a' })).toBe(false)
    expect(isChatSendImage({ path: 'a', dataUrl: 'd', mediaType: 'image/png', name: 'a' })).toBe(false)
    expect(isChatSendImage({ mediaType: 'image/png', name: 'a' })).toBe(false)
    expect(isChatSendImage(null)).toBe(false)
    expect(isChatSendImage('x')).toBe(false)
  })

  it('isChatSendPayload：images 可省略；正例（≤上限逐项合法）与非例（空数组/超限/条目非法）', () => {
    const base = { text: 'hi', connectorId: 'c1', modelId: 'm1' }
    const img = { path: 'C:\\a.png', mediaType: 'image/png', name: 'a' }
    expect(isChatSendPayload(base)).toBe(true)
    expect(isChatSendPayload({ ...base, images: [img] })).toBe(true)
    expect(isChatSendPayload({ ...base, images: Array.from({ length: CHAT_IMAGE_LIMITS.maxCount }, () => img) })).toBe(true)
    expect(isChatSendPayload({ ...base, images: [] })).toBe(false)
    expect(isChatSendPayload({ ...base, images: Array.from({ length: CHAT_IMAGE_LIMITS.maxCount + 1 }, () => img) })).toBe(false)
    expect(isChatSendPayload({ ...base, images: [{ path: 'a', mediaType: 'image/bmp', name: 'a' }] })).toBe(false)
    expect(isChatSendPayload({ ...base, images: 'x' })).toBe(false)
    expect(isChatSendPayload({ ...base, images: [42] })).toBe(false)
  })
})
