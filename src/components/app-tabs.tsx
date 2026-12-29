import { type Href } from 'expo-router';
import { TabList, Tabs, TabSlot, TabTrigger } from 'expo-router/ui';
import { StyleSheet, useColorScheme } from 'react-native';

import { Colors } from '@/constants/theme';

export default function AppTabs() {
  const scheme = useColorScheme();
  const colors = Colors[scheme === 'dark' ? 'dark' : 'light'];

  return (
    <Tabs style={[styles.tabsRoot, { backgroundColor: colors.background }]}>
      <TabSlot style={styles.tabSlot} />
      <TabList style={styles.hiddenTabList}>
        <TabTrigger name="index" href="/" />
        <TabTrigger name="task-notification" href={'/task-notification' as Href} />
        <TabTrigger name="incoming-share" href={'/incoming-share' as Href} />
        <TabTrigger name="workbench" href={'/workbench' as Href} />
        <TabTrigger name="quant-cb" href={'/quant-cb' as Href} />
        <TabTrigger name="video-factory" href={'/video-factory' as Href} />
        <TabTrigger name="notes" href="/notes" />
        <TabTrigger name="agent-activity" href={'/agent-activity' as Href} style={{ display: 'none' }} />
        <TabTrigger name="memory" href={'/memory' as Href} />
        <TabTrigger name="explore" href="/explore" />
      </TabList>
    </Tabs>
  );
}

const styles = StyleSheet.create({
  tabsRoot: {
    flex: 1,
  },
  tabSlot: {
    flex: 1,
  },
  hiddenTabList: {
    display: 'none',
  },
});
