const DEFAULT_MESSAGES = 100;

function readLimit(value = DEFAULT_MESSAGES) {
  if (!Number.isInteger(value) || value < 0) throw new Error('"messages" must be a whole number, 0 or more');
  return value;
}

export default {
  title: "Light Join",
  start({ settings, log }) {
    const limit = readLimit(settings.messages);
    return {
      attach() {
        const { ChatMessage } = globalThis.db;
        const { dump } = ChatMessage;
        // Foundry only uses this to build what a joining client is sent, oldest message first
        ChatMessage.dump = async function (...args) {
          const messages = await dump.apply(this, args);
          if (messages.length <= limit) return messages;
          log(`Sending the last ${limit} of ${messages.length} chat messages`);
          return messages.slice(messages.length - limit);
        };
      }
    };
  }
};
