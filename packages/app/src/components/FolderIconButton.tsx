import { Trans, useLingui } from '@lingui/react/macro';
import { FolderOpen } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { FrimousseEmojiPicker } from '@/components/emoji-picker';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { saveFolderConfig } from '@/lib/folder-config-api';
import { useFolderIcons } from '@/lib/gitquire/folder-icons';

interface Props {
  folderPath: string;
  onChange: () => void;
}

export function FolderIconButton({ folderPath, onChange }: Props) {
  const { t } = useLingui();
  const icons = useFolderIcons();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const icon = folderPath === '' ? undefined : icons.get(folderPath);

  if (folderPath === '') {
    return <FolderOpen className="size-5 text-muted-foreground" />;
  }

  async function save(next: string | null) {
    setSaving(true);
    const result = await saveFolderConfig(folderPath, { icon: next });
    setSaving(false);
    if (!result.ok) {
      toast.error(t`Could not save the folder icon. Try again.`);
      return;
    }
    setOpen(false);
    onChange();
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          data-testid="folder-icon-button"
          aria-label={icon ? t`Change folder icon` : t`Add folder icon`}
          title={icon ? t`Change folder icon` : t`Add folder icon`}
          disabled={saving}
          className="size-8 text-xl leading-none"
        >
          {icon ?? <FolderOpen className="size-5 text-muted-foreground" />}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-auto p-0" align="start" aria-label={t`Folder icon`}>
        <FrimousseEmojiPicker onSelect={(emoji) => void save(emoji)} />
        {icon ? (
          <div className="flex justify-end border-t p-2">
            <Button variant="ghost" size="sm" disabled={saving} onClick={() => void save(null)}>
              <Trans>Remove icon</Trans>
            </Button>
          </div>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
