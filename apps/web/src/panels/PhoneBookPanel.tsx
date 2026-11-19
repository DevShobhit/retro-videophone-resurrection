import { zodResolver } from '@hookform/resolvers/zod';
import { Pencil, Phone, Trash2 } from 'lucide-react';
import { useEffect, useState, type ReactElement } from 'react';
import { useForm } from 'react-hook-form';
import { useStore, type StoreApi } from 'zustand';
import { Button } from '../components/ui/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '../components/ui/context-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/ui/dialog';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '../components/ui/form';
import { Input } from '../components/ui/input';
import { phoneBookStore, type PhoneBookState } from '../stores/phoneBookStore';
import { ContactSchema, VALIDATION_MESSAGES, type Contact } from '../phone-book/validation';

export interface PhoneBookPanelProps {
  /** Starts a call to the contact (Requirement 19.3). */
  onCall(contact: Contact): void;
  /** Defaults to the app-wide IndexedDB-backed store. */
  store?: StoreApi<PhoneBookState>;
}

type Editing = { mode: 'add' } | { mode: 'edit'; original: Contact };

function ContactDialog({
  editing,
  store,
  onClose,
}: {
  editing: Editing;
  store: StoreApi<PhoneBookState>;
  onClose(): void;
}): ReactElement {
  const initial: Contact = editing.mode === 'edit' ? editing.original : { name: '', address: '' };
  const form = useForm<Contact>({ resolver: zodResolver(ContactSchema), defaultValues: initial });
  const title = editing.mode === 'edit' ? 'Edit contact' : 'Add contact';

  const onSubmit = async (values: Contact): Promise<void> => {
    const contact = { name: values.name.trim(), address: values.address.trim() };
    const { add, edit } = store.getState();
    const error =
      editing.mode === 'edit' ? await edit(editing.original.address, contact) : await add(contact);
    if (error === null) {
      onClose();
      return;
    }
    form.setError(error === 'DUPLICATE' ? 'address' : 'root', { message: VALIDATION_MESSAGES[error] });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Name and address are both required.</DialogDescription>
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="grid gap-3" noValidate>
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Name</FormLabel>
                  <FormControl>
                    <Input autoComplete="off" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="address"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Address</FormLabel>
                  <FormControl>
                    <Input autoComplete="off" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            {form.formState.errors.root?.message !== undefined && (
              <p role="alert">{form.formState.errors.root.message}</p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit">Save</Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}

/** Contact list with add, edit, delete and call (Requirement 19). Each row has a context menu and the same actions as buttons. */
export function PhoneBookPanel({ onCall, store = phoneBookStore }: PhoneBookPanelProps): ReactElement {
  const contacts = useStore(store, (s) => s.contacts);
  const persistError = useStore(store, (s) => s.persistError);
  const [editing, setEditing] = useState<Editing | null>(null);

  useEffect(() => {
    if (!store.getState().loaded) void store.getState().load();
  }, [store]);

  return (
    <div className="grid gap-2 p-2">
      <Button type="button" onClick={() => setEditing({ mode: 'add' })}>
        Add contact
      </Button>
      {persistError !== null && <p role="alert">{persistError}</p>}
      {contacts.length === 0 ? (
        <p role="status">No contacts</p>
      ) : (
        <ul className="m-0 list-none p-0" aria-label="Contacts">
          {contacts.map((c) => (
            <li key={c.address}>
              <ContextMenu>
                <ContextMenuTrigger asChild>
                  <div className="flex items-center justify-between gap-2 py-1">
                    <span>
                      {c.name} <span className="text-xs">{c.address}</span>
                    </span>
                    <span className="flex gap-1">
                      <Button type="button" size="icon" variant="outline" aria-label={`Call ${c.name}`} onClick={() => onCall(c)}>
                        <Phone aria-hidden="true" />
                      </Button>
                      <Button type="button" size="icon" variant="outline" aria-label={`Edit ${c.name}`} onClick={() => setEditing({ mode: 'edit', original: c })}>
                        <Pencil aria-hidden="true" />
                      </Button>
                      <Button type="button" size="icon" variant="outline" aria-label={`Delete ${c.name}`} onClick={() => void store.getState().remove(c.address)}>
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </span>
                  </div>
                </ContextMenuTrigger>
                <ContextMenuContent>
                  <ContextMenuItem onSelect={() => onCall(c)}>Call</ContextMenuItem>
                  <ContextMenuItem onSelect={() => setEditing({ mode: 'edit', original: c })}>Edit</ContextMenuItem>
                  <ContextMenuItem onSelect={() => void store.getState().remove(c.address)}>Delete</ContextMenuItem>
                </ContextMenuContent>
              </ContextMenu>
            </li>
          ))}
        </ul>
      )}
      {editing !== null && (
        <ContactDialog
          key={editing.mode === 'edit' ? editing.original.address : 'add'}
          editing={editing}
          store={store}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}
