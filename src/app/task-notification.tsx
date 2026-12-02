import { useEffect, useRef } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useOpenTaskChat } from '@/components/chat-workspace';

export default function TaskNotification() {
  const { conversation } = useLocalSearchParams<{ conversation?: string }>();
  const openChat = useOpenTaskChat();
  const router = useRouter();
  const handled = useRef(false);
  useEffect(() => {
    if (handled.current) return;
    handled.current = true;
    if (typeof conversation === 'string' && /^main_[\w-]+$/.test(conversation)) openChat(conversation);
    else router.replace('/');
  }, [conversation, openChat, router]);
  return null;
}
