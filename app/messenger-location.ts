const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;

export function messengerLocationFromUrl(url: URL) {
  const chat = url.searchParams.get("messageChat");
  const message = url.searchParams.get("messageId");
  const sequence = Number(url.searchParams.get("messageSeq"));
  return chat && message && uuid.test(chat) && uuid.test(message) && Number.isSafeInteger(sequence)
    && sequence > 0 && sequence < Number.MAX_SAFE_INTEGER ? { chat, message, sequence } : null;
}

export function messengerLocationUrl(origin: string, chat: string, message: string, sequence: number) {
  const url = new URL("/", origin);
  url.search = new URLSearchParams({ messageChat: chat, messageId: message, messageSeq: String(sequence) }).toString();
  return url.href;
}
