import {
  MAX_CHARS,
  codePointLength,
  formatMessage,
  validateMessage,
  type ChatMessage,
  type Pane,
} from '@rvr/core/chat';
import { useState, type FormEvent, type ReactElement } from 'react';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Label } from '../components/ui/label';
import { ScrollArea } from '../components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../components/ui/tabs';
import { messagesForPane, useChatStore } from '../stores/chatStore';

export interface TalkPanelProps {
  /** Display name used as the sender. */
  selfName: string;
  /** Participants a private message can go to. */
  participants: readonly string[];
  /** Sends over the data channel. A thrown error or `false` marks the message undelivered (Requirement 6.4). */
  transmit(msg: ChatMessage): boolean | void;
  /** Injected time source. */
  now(): number;
}

function MessageList({ pane, label }: { pane: Pane; label: string }): ReactElement {
  const all = useChatStore((s) => s.messages);
  const messages = messagesForPane(all, pane);
  return (
    <ScrollArea className="h-40 rounded border" aria-label={label}>
      <ul className="m-0 list-none p-2" aria-label={label}>
        {messages.map((m) => (
          <li key={m.id}>
            {formatMessage(m)}
            {m.status === 'Undelivered' && <strong> (undelivered)</strong>}
          </li>
        ))}
      </ul>
    </ScrollArea>
  );
}

/** Public and private chat (Requirement 6). Messages over 1000 characters are rejected with the limit shown. */
export function TalkPanel({ selfName, participants, transmit, now }: TalkPanelProps): ReactElement {
  const send = useChatStore((s) => s.send);
  const [text, setText] = useState('');
  const [target, setTarget] = useState<string | null>(null);
  const [tab, setTab] = useState<'public' | 'private'>('public');
  const [error, setError] = useState<string | null>(null);

  const length = codePointLength(text);
  const overLimit = !validateMessage(text).ok;
  const privateWithoutTarget = tab === 'private' && target === null;

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    const v = validateMessage(text);
    if (!v.ok) {
      setError(v.error);
      return;
    }
    if (text.trim() === '' || privateWithoutTarget) return;
    const outcome = send(
      {
        sender: selfName,
        text,
        timestamp: now(),
        visibility: tab === 'private' && target !== null ? { kind: 'Private', target } : { kind: 'Public' },
      },
      transmit,
    );
    if (outcome.kind === 'rejected') {
      setError(outcome.error);
      return;
    }
    setError(null);
    setText('');
  };

  return (
    <div className="grid gap-2 p-2">
      <Tabs value={tab} onValueChange={(v) => setTab(v as 'public' | 'private')}>
        <TabsList aria-label="Chat panes">
          <TabsTrigger value="public">Public</TabsTrigger>
          <TabsTrigger value="private">Private</TabsTrigger>
        </TabsList>
        <TabsContent value="public">
          <MessageList pane="PublicPane" label="Public messages" />
        </TabsContent>
        <TabsContent value="private">
          <MessageList pane="PrivatePane" label="Private messages" />
          <div className="mt-2 grid gap-1">
            <Label>Send to</Label>
            <Select value={target ?? undefined} onValueChange={setTarget} disabled={participants.length === 0}>
              <SelectTrigger aria-label="Private message recipient">
                <SelectValue placeholder="Choose a participant" />
              </SelectTrigger>
              <SelectContent>
                {participants.map((p) => (
                  <SelectItem key={p} value={p}>
                    {p}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </TabsContent>
      </Tabs>
      <form onSubmit={submit} className="grid gap-1" aria-label="Send message">
        <Label htmlFor="rvr-chat-input">Message</Label>
        <div className="flex gap-2">
          <Input
            id="rvr-chat-input"
            value={text}
            autoComplete="off"
            aria-invalid={overLimit}
            aria-describedby="rvr-chat-count"
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
            }}
          />
          <Button type="submit" disabled={privateWithoutTarget}>
            Send
          </Button>
        </div>
        <span id="rvr-chat-count" className="text-xs">
          {length}/{MAX_CHARS}
        </span>
        {(error !== null || overLimit) && <p role="alert">{error ?? `Limit is ${MAX_CHARS} characters`}</p>}
      </form>
    </div>
  );
}
