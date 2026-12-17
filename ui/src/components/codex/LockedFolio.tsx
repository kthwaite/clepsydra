import { Lock } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useEncryptionConfig } from "#/api/encryption";
import { Section } from "#/components/codex/Section";
import { Button } from "#/components/ui/button";
import { useEncryptionActions } from "#/crypto/EncryptionProvider";
import type { DecryptedBodyState } from "#/editor/useDecryptedPageBody";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";

type LockedFolioProps = {
  path: string;
  title: string;
  tags: string[];
  derivedTags?: string[];
  state: Exclude<DecryptedBodyState, { status: "plain" }>;
  properties?: ReactNode;
  pageActions?: ReactNode;
};

export function LockedFolio({
  path,
  title,
  tags,
  derivedTags = [],
  state,
  properties,
  pageActions,
}: LockedFolioProps) {
  const config = useEncryptionConfig();
  const actions = useEncryptionActions();
  const [password, setPassword] = useState("");
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [recoveryIdentity, setRecoveryIdentity] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const unlockWithPassword = async () => {
    if (busy || !password) return;
    setBusy(true);
    setError(null);
    try {
      await actions.unlockWithPassword(password);
    } catch {
      setError("Unable to unlock this note. Check the password and try again.");
    } finally {
      setPassword("");
      setBusy(false);
    }
  };

  const unlockWithRecovery = async () => {
    if (busy || !recoveryIdentity.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await actions.unlockWithImportedIdentity(recoveryIdentity.trim());
    } catch {
      setError("Unable to validate the recovery identity.");
    } finally {
      setRecoveryIdentity("");
      setBusy(false);
    }
  };

  return (
    <div className="cl-noscroll h-full overflow-auto">
      <main className="grid min-h-full grid-cols-[minmax(0,1fr)] content-start gap-y-6 lg:grid-cols-[minmax(0,1fr)_clamp(276px,21vw,320px)] lg:grid-rows-[auto_1fr]">
        <header className="mx-auto w-full min-w-0 max-w-[756px] px-7 pt-6 max-md:px-4">
          <div className="flex items-center gap-2 text-[13px] text-mute">
            <Lock aria-hidden className="size-3.5" />
            <span>Protected folio</span>
          </div>
          <h1 className="mt-2 break-words text-[52px] font-black leading-[1.08] tracking-[-0.04em] text-ink max-md:text-[38px]">
            {title || path}
          </h1>
          <p className="mt-3.5 break-all text-[13px] text-mute">{path}</p>
          {tags.length > 0 ? (
            <section
              aria-label="Tags"
              className="mt-1.5 text-[13px] text-accent"
            >
              {tags.map((tag) => `#${tag}`).join(" ")}
            </section>
          ) : null}
          {derivedTags.length > 0 ? (
            <section
              aria-label="Read-only Tags"
              className="mt-1.5 text-[13px] text-accent"
            >
              {derivedTags.map((tag) => `#${tag}`).join(" ")}
            </section>
          ) : null}
        </header>

        {properties || pageActions ? (
          <aside className="flex min-w-0 flex-col gap-5 px-4 py-4 max-lg:row-start-3 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:border-l lg:border-keyline">
            {properties}
            {pageActions ? (
              <Section label="Page actions" pip="dim" compact>
                {pageActions}
              </Section>
            ) : null}
          </aside>
        ) : null}

        <section className="mx-auto w-full min-w-0 max-w-[756px] self-start px-7 pb-8 max-md:px-4 lg:col-start-1 lg:row-start-2">
          {state.status === "decrypting" ? (
            <p className="text-[14.5px] text-mute">
              Decrypting protected note…
            </p>
          ) : (
            <div className="flex flex-col gap-5">
              <div>
                <h2 className="border-b border-keyline pb-2 text-[21px] font-[800] leading-tight tracking-[-0.025em] text-ink">
                  Unlock protected note
                </h2>
                <p className="mt-2 text-[14.5px] leading-[1.55] text-mute">
                  The encrypted body is unavailable until the vault identity is
                  unlocked in this browser session.
                </p>
              </div>
              <div className="flex flex-col gap-3.5">
                {state.status === "error" ? (
                  <p role="alert" className="text-[13.5px] text-hot">
                    {state.error}
                  </p>
                ) : null}
                {config.data?.wrapped_identity && !recoveryMode ? (
                  <>
                    <label className="flex flex-col gap-1.5">
                      <span className="text-[13px] text-mute">
                        Encryption password
                      </span>
                      <input
                        aria-label="Encryption password"
                        type="password"
                        value={password}
                        disabled={busy}
                        onChange={(event) => setPassword(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            void unlockWithPassword();
                          }
                        }}
                        className={cn(
                          "h-11 w-full shrink-0 bg-sink px-3.5 text-[15px] text-ink disabled:opacity-45",
                          FOCUS_RING_NATIVE,
                        )}
                      />
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="primary"
                        isDisabled={busy || !password}
                        onPress={() => void unlockWithPassword()}
                      >
                        {busy ? "Unlocking…" : "Unlock note"}
                      </Button>
                      <Button
                        variant="secondary"
                        isDisabled={busy}
                        onPress={() => setRecoveryMode(true)}
                      >
                        Use recovery identity
                      </Button>
                    </div>
                  </>
                ) : (
                  <>
                    <label className="flex flex-col gap-1.5">
                      <span className="text-[13px] text-mute">
                        Recovery identity
                      </span>
                      <textarea
                        aria-label="Recovery identity"
                        data-code-editor=""
                        value={recoveryIdentity}
                        disabled={busy}
                        rows={3}
                        spellCheck={false}
                        onChange={(event) =>
                          setRecoveryIdentity(event.target.value)
                        }
                        className={cn(
                          "w-full shrink-0 resize-y bg-sink px-3.5 py-3 text-[12.5px] leading-[1.55] text-ink disabled:opacity-45",
                          FOCUS_RING_NATIVE,
                        )}
                      />
                    </label>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="primary"
                        isDisabled={busy || !recoveryIdentity.trim()}
                        onPress={() => void unlockWithRecovery()}
                      >
                        {busy ? "Validating…" : "Import and unlock"}
                      </Button>
                      {config.data?.wrapped_identity ? (
                        <Button
                          variant="secondary"
                          isDisabled={busy}
                          onPress={() => setRecoveryMode(false)}
                        >
                          Use password
                        </Button>
                      ) : null}
                    </div>
                  </>
                )}
                {error ? (
                  <p
                    role="alert"
                    aria-live="assertive"
                    className="text-[13.5px] text-hot"
                  >
                    {error}
                  </p>
                ) : null}
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
