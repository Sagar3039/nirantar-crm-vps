import React from "react";
import ChatThread from "@/components/conversations/ChatThread";

export default function ConversationPanel({
  contact,
  messages = [],
  msgTab = "SMS",
  setMsgTab,
  msgInput = "",
  setMsgInput,
  emailSubject = "",
  setEmailSubject,
  selectedNumber = "",
  setSelectedNumber,
  defaultNumber = "",
  conversationNumber = "",
  smsOff = false, // no way to text yet (hooks/useTextingSetup.js)
  phoneOff = false,
  attachments = [],
  setAttachments,
  twilioNumbers = [],
  msgSending = false,
  msgError = "",
  onSend,
  onCall,
  onRetry,
  onViewActivity,
  user,
  staffList = [],
  starred = false,
  onToggleStar,
  onDelete,
  onOpenBusinessTab,
  showContextPanel = true,
  onToggleContextPanel,
  snippets = [],
  accountId = "",
  onOpenContact,
  openContactLabel,
  mailboxProvider,
  onMailboxProviderChange,
  isUnread = false, // read / unread, like the Conversations inbox (hooks/useContactConversationRead.js)
  onToggleRead,
}) {
  return (
    <ChatThread
      contact={contact}
      messages={messages}
      message={msgInput}
      setMessage={setMsgInput}
      channel={msgTab === "Internal Comment" ? "Note" : msgTab}
      setChannel={(ch) => setMsgTab?.(ch === "Note" ? "Internal Comment" : ch)}
      phoneNumbers={twilioNumbers}
      selectedNumber={selectedNumber}
      setSelectedNumber={setSelectedNumber}
      defaultNumber={defaultNumber}
      conversationNumber={conversationNumber}
      smsOff={smsOff}
      phoneOff={phoneOff}
      attachments={attachments}
      setAttachments={setAttachments}
      emailSubject={emailSubject}
      setEmailSubject={setEmailSubject}
      mailboxProvider={mailboxProvider}
      onMailboxProviderChange={onMailboxProviderChange}
      onSend={onSend}
      sending={msgSending}
      error={msgError}
      onCall={onCall}
      onRetry={onRetry}
      onViewActivity={onViewActivity}
      currentUser={user}
      staffList={staffList}
      starred={starred}
      onToggleStar={onToggleStar}
      onDelete={onDelete}
      onOpenBusinessTab={onOpenBusinessTab}
      showContextPanel={showContextPanel}
      onToggleContextPanel={onToggleContextPanel}
      snippets={snippets}
      accountId={accountId}
      onOpenContact={onOpenContact}
      openContactLabel={openContactLabel}
      isUnread={isUnread}
      onToggleRead={onToggleRead}
    />
  );
}