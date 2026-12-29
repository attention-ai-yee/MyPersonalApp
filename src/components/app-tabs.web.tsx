import { type Href } from 'expo-router';
import {
  Tabs,
  TabList,
  TabTrigger,
  TabSlot,
  TabTriggerSlotProps,
  TabListProps,
} from 'expo-router/ui';
import { Pressable, View, StyleSheet, useWindowDimensions } from 'react-native';

import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { ThemedText } from './themed-text';
import { ThemedView } from './themed-view';

export default function AppTabs() {
  return (
    <Tabs>
      <TabList asChild>
        <CustomTabList>
          <TabTrigger name="index" href="/" asChild>
            <TabButton>对话</TabButton>
          </TabTrigger>
          <TabTrigger name="workbench" href={'/workbench' as Href} asChild>
            <TabButton>工作台</TabButton>
          </TabTrigger>
          <TabTrigger name="quant-cb" href={'/quant-cb' as Href} style={{ display: 'none' }} />
          <TabTrigger name="video-factory" href={'/video-factory' as Href} style={{ display: 'none' }} />
          <TabTrigger name="notes" href="/notes" asChild>
            <TabButton>笔记</TabButton>
          </TabTrigger>
          <TabTrigger name="agent-activity" href={'/agent-activity' as Href} style={{ display: 'none' }} />
          <TabTrigger name="memory" href={'/memory' as Href} style={{ display: 'none' }} />
          <TabTrigger name="explore" href="/explore" asChild>
            <TabButton>我的</TabButton>
          </TabTrigger>
        </CustomTabList>
      </TabList>
      <TabSlot style={{ flex: 1, minHeight: 0 }} />
    </Tabs>
  );
}

export function TabButton({ children, isFocused, ref: _ref, ...props }: TabTriggerSlotProps) {
  return (
    <Pressable {...props} style={({ pressed }) => pressed && styles.pressed}>
      <ThemedView
        type={isFocused ? 'accentSoft' : 'background'}
        style={styles.tabButtonView}>
        <ThemedText type="smallBold" themeColor={isFocused ? 'accent' : 'textSecondary'}>
          {children}
        </ThemedText>
      </ThemedView>
    </Pressable>
  );
}

export function CustomTabList(props: TabListProps) {
  const compact = useWindowDimensions().width < 560;
  const theme = useTheme();
  return (
    <View {...props} style={[styles.tabListContainer, { backgroundColor: theme.backgroundElement }]}>
      <ThemedView type="backgroundElement" style={styles.innerContainer}>
        {!compact && <ThemedText type="smallBold" style={styles.brandText}>
          MyPersonalApp
        </ThemedText>}
        {props.children}
      </ThemedView>
    </View>
  );
}

const styles = StyleSheet.create({
  tabListContainer: {
    width: '100%',
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.one,
    justifyContent: 'center',
    alignItems: 'center',
    flexDirection: 'row',
  },
  innerContainer: {
    paddingVertical: Spacing.two,
    paddingHorizontal: Spacing.four,
    borderRadius: Spacing.five,
    flexDirection: 'row',
    alignItems: 'center',
    flexGrow: 1,
    justifyContent: 'center',
    gap: Spacing.one,
    maxWidth: MaxContentWidth,
  },
  brandText: {
    marginRight: 'auto',
  },
  pressed: {
    opacity: 0.7,
  },
  tabButtonView: {
    paddingVertical: Spacing.one,
    paddingHorizontal: 10,
    borderRadius: 12,
  },
});
