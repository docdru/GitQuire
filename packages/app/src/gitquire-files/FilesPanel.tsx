import type { ForwardLinkLocalTarget } from '@gitquire/core/schemas/api';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { File, Image as ImageIcon, TextSearch } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import {
  fetchForwardLinks,
  INITIAL_VISIBLE,
  LinkRow,
  SectionTrigger,
  ShowMoreButton,
} from '@/components/LinksPanel';
import { usePageList } from '@/components/PageListContext';
import { LINT_NAV_EVENT, type LintNavDetail } from '@/components/ProblemsPanel';
import { isKnownPageDocName } from '@/components/page-membership';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible';
import { Panel, PanelBody, PanelEmpty, PanelError } from '@/components/ui/panel';
import { Separator } from '@/components/ui/separator';
import { rememberPendingSourceNavigation } from '@/editor/source-editor-navigation';
import { useConfigContext } from '@/lib/config-provider';
import { hashFromAssetPath } from '@/lib/doc-hash';
import { ownAssetFolders } from '@/lib/gitquire/asset-folders';
import { filesUsedOnPage, isImageFile, unusedPageFiles } from './page-files';

function fileName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function FileIcon({ image }: { image: boolean }) {
  return image ? <ImageIcon className="size-3.5" /> : <File className="size-3.5" />;
}

function FilesSection({
  title,
  count,
  isLoading,
  children,
}: {
  title: string;
  count: number | null;
  isLoading: boolean;
  children: ReactNode;
}) {
  return (
    <Collapsible defaultOpen>
      <SectionTrigger title={title} count={count} isLoading={isLoading} />
      <CollapsibleContent>
        <div className="px-2 pb-3" aria-busy={isLoading}>
          {children}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

function FileRows<T>({ files, row }: { files: readonly T[]; row: (file: T) => ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <div className="flex flex-col gap-1">
        {(expanded ? files : files.slice(0, INITIAL_VISIBLE)).map(row)}
      </div>
      <ShowMoreButton
        total={files.length}
        expanded={expanded}
        onToggle={() => setExpanded((previous) => !previous)}
      />
    </>
  );
}

function PageFiles({
  docName,
  onDestinationComplete,
}: {
  docName: string;
  onDestinationComplete?: (target?: HTMLElement) => void;
}) {
  const { t } = useLingui();
  const { merged } = useConfigContext();
  const { pages, assetPaths, filePaths, loading, error: pageListError } = usePageList();
  const known = isKnownPageDocName(pages, docName);
  const { data, isLoading, error } = useQuery({
    queryKey: ['forward-links', docName],
    queryFn: () => fetchForwardLinks(docName),
    enabled: !loading && known,
  });
  const moved = !loading && pageListError === null && !known && data !== undefined;
  const used = filesUsedOnPage(data?.localTargets ?? []);
  const unused =
    data?.localTargets === undefined
      ? []
      : unusedPageFiles(
          ownAssetFolders(merged?.content?.attachmentFolderPath, docName),
          [...assetPaths, ...filePaths],
          used,
        );

  function goToReference(target: ForwardLinkLocalTarget): void {
    const detail: LintNavDetail = {
      docName,
      line: target.line + 1,
      column: target.column + 1,
      source: 'links',
      onNavigated: onDestinationComplete,
    };
    rememberPendingSourceNavigation(docName, { kind: 'lint', detail });
    window.dispatchEvent(new CustomEvent(LINT_NAV_EVENT, { detail }));
  }

  function usedRow(target: ForwardLinkLocalTarget) {
    const path = target.resolvedTarget ?? target.href;
    const name = fileName(path);
    const icon = <FileIcon image={target.role === 'image' || isImageFile(path)} />;
    if (target.status === 'exact' || target.status === 'fallback') {
      return (
        <LinkRow
          key={path}
          icon={icon}
          title={name}
          titleHover={path}
          path={path}
          href={hashFromAssetPath(path)}
          trailing={
            <Button
              variant="ghost"
              size="icon-xs"
              className="relative z-10 text-muted-foreground"
              aria-label={t`Go to ${name} on the page`}
              title={t`Go to its place on the page`}
              onClick={() => goToReference(target)}
            >
              <TextSearch aria-hidden="true" />
            </Button>
          }
        />
      );
    }
    const status =
      target.reason === 'excluded'
        ? t`Excluded`
        : target.status === 'missing'
          ? t`Missing`
          : t`Unresolvable`;
    return (
      <LinkRow
        key={path}
        icon={icon}
        iconColorClass="text-warning"
        title={name}
        titleHover={path}
        path={path}
        ariaLabel={t`${status}: ${name}. Go to its place on the page`}
        onClick={() => goToReference(target)}
        trailing={
          <Badge variant="outline" className="font-normal text-muted-foreground">
            {status}
          </Badge>
        }
      />
    );
  }

  return (
    <>
      <FilesSection
        title={t`On this page`}
        count={error !== null || moved || data?.localTargets === undefined ? null : used.length}
        isLoading={isLoading}
      >
        {error ? (
          <PanelError className="px-3">{error.message}</PanelError>
        ) : moved ? (
          <PanelEmpty role="status" className="px-3">
            <Trans>This page is no longer at this path.</Trans>
          </PanelEmpty>
        ) : data === undefined ? null : data.localTargets === undefined ? (
          <PanelEmpty className="px-3">
            <Trans>Attachment details aren't available yet.</Trans>
          </PanelEmpty>
        ) : used.length === 0 ? (
          <PanelEmpty className="px-3">
            <Trans>This page has no images or attached files.</Trans>
          </PanelEmpty>
        ) : (
          <FileRows files={used} row={usedRow} />
        )}
      </FilesSection>
      {unused.length > 0 ? (
        <>
          <Separator />
          <FilesSection title={t`Stored but not used`} count={unused.length} isLoading={false}>
            <FileRows
              files={unused}
              row={(path) => (
                <LinkRow
                  key={path}
                  icon={<FileIcon image={isImageFile(path)} />}
                  title={fileName(path)}
                  titleHover={path}
                  path={path}
                  href={hashFromAssetPath(path)}
                />
              )}
            />
          </FilesSection>
        </>
      ) : null}
    </>
  );
}

export function FilesPanel({
  docName,
  onDestinationComplete,
}: {
  docName: string;
  onDestinationComplete?: (target?: HTMLElement) => void;
}) {
  return (
    <Panel>
      <PanelBody className="px-0 py-0">
        <PageFiles key={docName} docName={docName} onDestinationComplete={onDestinationComplete} />
      </PanelBody>
    </Panel>
  );
}
