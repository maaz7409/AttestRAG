import { createContext, type ReactNode, useContext } from "react";
import { useChat } from "./useChat";

const ChatContext = createContext<ReturnType<typeof useChat> | null>(null);

/** Keeps the open chat alive across pages, so an answer isn't lost by navigating away. */
export function ChatProvider({ children }: { children: ReactNode }) {
  return <ChatContext.Provider value={useChat()}>{children}</ChatContext.Provider>;
}

export function useChatContext() {
  const chat = useContext(ChatContext);
  if (!chat) throw new Error("useChatContext must be used inside ChatProvider");
  return chat;
}
