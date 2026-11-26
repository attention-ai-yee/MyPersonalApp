import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

const SECRET_TEST_KEY = 'mypersonalapp.secret_memo';

export interface SecureVaultState {
  available: boolean;
  value: string | null;
  error?: string;
}

export async function readSecretMemo(): Promise<SecureVaultState> {
  if (Platform.OS === 'web') {
    return {
      available: false,
      value: null,
      error: 'Web 预览不支持 iOS Keychain；安装到 iPhone 后可测试真实 SecureStore。',
    };
  }

  try {
    const available = await SecureStore.isAvailableAsync();
    if (!available) {
      return { available: false, value: null, error: '当前设备不支持 SecureStore' };
    }
    const value = await SecureStore.getItemAsync(SECRET_TEST_KEY);
    return { available: true, value };
  } catch (err) {
    return {
      available: false,
      value: null,
      error: err instanceof Error ? err.message : '读取安全存储失败',
    };
  }
}

export async function writeSecretMemo(secret: string): Promise<void> {
  const trimmed = secret.trim();
  if (!trimmed) {
    throw new Error('请输入要写入 Keychain 的测试内容');
  }
  if (Platform.OS === 'web') {
    throw new Error('Web 预览不支持写入 iOS Keychain');
  }
  await SecureStore.setItemAsync(SECRET_TEST_KEY, trimmed, {
    keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  });
}

export async function clearSecretMemo(): Promise<void> {
  if (Platform.OS === 'web') {
    return;
  }
  await SecureStore.deleteItemAsync(SECRET_TEST_KEY);
}
