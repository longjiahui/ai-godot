/**
 * apiKey 加密实现（生产）：Electron safeStorage（Windows DPAPI 等平台凭据机制）。
 * 独立模块隔离 electron 值导入——ChatService / connectors.ts 保持零 electron 依赖
 * （bun 脚本与单测可加载），生产实现由组合根（companion.ts）注入。
 * safeStorage 不可用 = 保存/解密结构化拒绝（fail-fast，不做明文降级）。
 */

import { safeStorage } from 'electron'
import { ServiceError } from '../errors'
import type { ApiKeyCipher, ApiKeyCipherText } from './connectors'

function assertAvailable(): void {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new ServiceError('E_CONNECTOR_CRYPTO', '当前环境不支持凭据加密（safeStorage 不可用），无法处理 apiKey')
  }
}

export function createSafeStorageCipher(): ApiKeyCipher {
  return {
    encrypt(plain: string): ApiKeyCipherText {
      assertAvailable()
      return { enc: 'safeStorage', data: safeStorage.encryptString(plain).toString('base64') }
    },
    decrypt(cipher: ApiKeyCipherText): string {
      if (cipher.enc !== 'safeStorage') {
        throw new ServiceError('E_CONNECTOR_CRYPTO', `apiKey 密文形态不匹配: ${cipher.enc}（当前实现为 safeStorage）`)
      }
      assertAvailable()
      return safeStorage.decryptString(Buffer.from(cipher.data, 'base64'))
    }
  }
}
