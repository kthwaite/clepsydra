import { useNavigate } from "@tanstack/react-router";
import type { FormEvent } from "react";
import { useEffect, useRef, useState } from "react";
import type {
  BaseFilter,
  BaseMutationResponse,
  CreateBaseRequest,
} from "#/api/bases";
import { formatApiError, isApiConflict } from "#/api/error";
import { Button } from "#/components/ui/button";
import { Dialog } from "#/components/ui/dialog";
import { TextField } from "#/components/ui/text-field";
import { BaseFilterEditor } from "./BaseFilterEditor";
import {
  createMinimalDraft,
  isValidBaseSlug,
  slugifyBaseName,
  toWire,
} from "./definition-model";
import { validateFilterDraft } from "./filter-diagnostics";

interface CreateBaseDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onCreate: (
    request: CreateBaseRequest,
  ) => Promise<Pick<BaseMutationResponse, "slug">>;
  isPending?: boolean;
}

export function CreateBaseDialog({
  isOpen,
  onClose,
  onCreate,
  isPending = false,
}: CreateBaseDialogProps) {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugWasEdited, setSlugWasEdited] = useState(false);
  const [nameError, setNameError] = useState<string>();
  const [slugError, setSlugError] = useState<string>();
  const [requestError, setRequestError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const filterFocusTargets = useRef(new Map<string, HTMLElement>());
  const slugInput = useRef<HTMLInputElement>(null);
  const [filter, setFilter] = useState<BaseFilter>();
  const busy = isPending || submitting;
  const filterDiagnostics = validateFilterDraft(filter, slug);

  useEffect(() => {
    if (!isOpen) {
      setName("");
      setSlug("");
      setSlugWasEdited(false);
      setNameError(undefined);
      setSlugError(undefined);
      setRequestError(undefined);
      setFilter(undefined);
      setSubmitting(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (slugError) slugInput.current?.focus();
  }, [slugError]);

  function changeName(nextName: string) {
    setName(nextName);
    setNameError(undefined);
    if (!slugWasEdited) setSlug(slugifyBaseName(nextName));
  }

  function changeSlug(nextSlug: string) {
    setSlugWasEdited(true);
    setSlug(nextSlug);
    setSlugError(undefined);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;

    const normalizedName = name.trim();
    const normalizedSlug = slug.trim();
    const nextNameError = normalizedName ? undefined : "Name is required.";
    const nextSlugError = !normalizedSlug
      ? "Slug is required."
      : isValidBaseSlug(normalizedSlug)
        ? undefined
        : "Use only letters, numbers, underscores, and hyphens.";

    setNameError(nextNameError);
    setSlugError(nextSlugError);
    setRequestError(undefined);
    if (nextNameError) {
      nameInput.current?.focus();
      return;
    }
    if (nextSlugError) return;
    if (filterDiagnostics.length > 0) {
      const path = filterDiagnostics[0].path;
      if (path) filterFocusTargets.current.get(path)?.focus();
      return;
    }

    setSubmitting(true);
    try {
      const definition = toWire(
        createMinimalDraft(normalizedName, undefined, filter),
      );
      const response = await onCreate({ slug: normalizedSlug, definition });
      onClose();
      const destination = {
        to: "/bases/$slug/edit",
        params: { slug: response.slug },
      };
      await navigate(destination as never);
    } catch (error) {
      const message = formatApiError(error, "Base could not be created.");
      if (isApiConflict(error)) {
        setSlugError(message);
      } else {
        setRequestError(message);
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      title="Create base"
      className="max-w-3xl"
      description="Save a reusable view over pages without moving or owning them."
      isDismissable={!busy}
      isCloseDisabled={busy}
      footer={
        <>
          <Button variant="secondary" onPress={onClose} isDisabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="create-base-form"
            isDisabled={busy}
          >
            {busy ? "Creating…" : "Create base"}
          </Button>
        </>
      }
    >
      <form id="create-base-form" className="space-y-4" onSubmit={submit}>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label="Name"
            value={name}
            onChange={changeName}
            inputRef={nameInput}
            autoFocus
            isDisabled={busy}
            isInvalid={!!nameError}
            errorMessage={nameError}
            placeholder="Reading Log"
          />
          <TextField
            label="Slug"
            value={slug}
            onChange={changeSlug}
            isDisabled={busy}
            inputRef={slugInput}
            isInvalid={!!slugError}
            errorMessage={slugError}
            description="Vault filename: letters, numbers, underscores, and hyphens."
            placeholder="reading-log"
          />
        </div>
        <section
          aria-labelledby="base-membership-heading"
          className="bg-ground p-3 sm:p-4"
        >
          <h3
            id="base-membership-heading"
            className="font-[800] tracking-[-0.025em] text-[19px] text-ink"
          >
            Include pages
          </h3>
          <div className="mt-3">
            <BaseFilterEditor
              value={filter}
              properties={[]}
              onChange={setFilter}
              diagnostics={filterDiagnostics}
              registerFocus={(path, element) => {
                if (element) filterFocusTargets.current.set(path, element);
                else filterFocusTargets.current.delete(path);
              }}
            />
          </div>
          <p className="mt-3 text-[12.5px] text-mute">
            Default view: All · Table · Title
          </p>
        </section>
        {requestError && (
          <p role="alert" className="text-xs text-hot">
            {requestError}
          </p>
        )}
      </form>
    </Dialog>
  );
}
