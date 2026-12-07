self.addEventListener('push', event => {
  const item = event.data.json();
  event.waitUntil(self.registration.showNotification(item.title, {
    body: item.body, tag: item.id, data: {task: item.task, conversation: item.conversation}
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL(self.registration.scope);
  const {task, conversation} = event.notification.data || {};
  if (task) url.searchParams.set('task', task);
  if (conversation) url.searchParams.set('conversation', conversation);
  if (!task) url.searchParams.set('view', 'workbench');
  event.waitUntil(clients.openWindow(url.href));
});
