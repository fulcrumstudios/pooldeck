/** The parts of Chrome's extension API these scripts use, so they are type-checked without another dependency. */
declare namespace chrome {
  interface ChromeEvent<Listener> {
    addListener(listener: Listener): void;
  }

  namespace runtime {
    /** Missing once this copy of the extension was updated or removed. */
    const id: string | undefined;
    const lastError: { message?: string } | undefined;
    interface MessageSender {
      id?: string;
    }
    const onInstalled: ChromeEvent<() => void>;
    const onStartup: ChromeEvent<() => void>;
    const onMessage: ChromeEvent<(message: unknown, sender: MessageSender, sendResponse: (response?: unknown) => void) => boolean | void>;
    function sendMessage(message: unknown, responseCallback?: (response?: unknown) => void): void;
    function getManifest(): { version: string };
  }

  namespace storage {
    const local: {
      get(keys: string[], done: (items: Record<string, unknown>) => void): void;
      set(items: Record<string, unknown>, done?: () => void): void;
    };
    const onChanged: ChromeEvent<(changes: Record<string, { newValue?: unknown }>, area: string) => void>;
  }

  namespace alarms {
    const onAlarm: ChromeEvent<(alarm: { name: string }) => void>;
    function create(name: string, options: { when: number }): void;
    function clear(name: string): void;
  }

  namespace action {
    function setBadgeText(details: { text: string }): void;
    function setBadgeBackgroundColor(details: { color: string }): void;
    function setTitle(details: { title: string }): void;
  }

  namespace permissions {
    interface Permissions {
      origins: string[];
    }
    const onAdded: ChromeEvent<() => void>;
    const onRemoved: ChromeEvent<() => void>;
    function contains(permissions: Permissions): Promise<boolean>;
    function request(permissions: Permissions): Promise<boolean>;
    function remove(permissions: Permissions): Promise<boolean>;
  }

  namespace scripting {
    interface RegisteredContentScript {
      id: string;
      matches?: string[];
      js?: string[];
      runAt?: 'document_idle';
      persistAcrossSessions?: boolean;
    }
    function getRegisteredContentScripts(): Promise<RegisteredContentScript[]>;
    function registerContentScripts(scripts: RegisteredContentScript[]): Promise<void>;
    function unregisterContentScripts(filter: { ids: string[] }): Promise<void>;
  }
}
