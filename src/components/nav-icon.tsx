import { SymbolView, type SFSymbol } from 'expo-symbols';
import { Platform, Text } from 'react-native';

export function NavIcon({
  name,
  fallback,
  size = 18,
  color,
}: {
  name: SFSymbol;
  fallback: string;
  size?: number;
  color: string;
}) {
  if (Platform.OS === 'ios') {
    return <SymbolView name={name} size={size} tintColor={color} />;
  }
  return <Text style={{ color, fontSize: size - 1, fontWeight: '600' }}>{fallback}</Text>;
}
