import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readTextFile, remove } from '@tauri-apps/plugin-fs';
import BookDiscoveryDialog from '@/app/library/components/BookDiscoveryDialog';
import { downloadEdition, searchByTitle } from '@/services/zlibrary/client';
import { CATALOG_ORIGIN } from '@/services/zlibrary/catalog';
import { useLibraryStore } from '@/store/libraryStore';
import { navigateToReader } from '@/utils/nav';
import { openWebBrowser } from '@/services/webBrowser/webBrowser';

const { importBook, saveLibraryBooks, translate } = vi.hoisted(() => ({
  importBook: vi.fn(),
  saveLibraryBooks: vi.fn(),
  translate: (key: string) => key,
}));
vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    appService: { importBook },
    envConfig: { getAppService: async () => ({ saveLibraryBooks }) },
  }),
}));
vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => translate }));
vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/components/Dialog', () => ({
  default: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@/services/zlibrary/client', () => ({ searchByTitle: vi.fn(), downloadEdition: vi.fn() }));
vi.mock('@tauri-apps/plugin-fs', () => ({
  BaseDirectory: { AppData: 1 },
  readTextFile: vi.fn(),
  remove: vi.fn(),
}));
vi.mock('@/utils/nav', () => ({ navigateToReader: vi.fn() }));
vi.mock('@/services/webBrowser/webBrowser', () => ({ openWebBrowser: vi.fn() }));
vi.mock('@/services/webBrowser/webBrowserOptions', () => ({ getWebBrowserOptions: () => ({}) }));

const edition = {
  title: 'Example',
  author: 'Writer',
  format: 'epub',
  url: CATALOG_ORIGIN + '/book/1/example',
};
const other = { ...edition, format: 'pdf', url: CATALOG_ORIGIN + '/book/2/example' };
const path = '/cache/catalog-00000000-0000-0000-0000-000000000001.epub';
const localBook = { title: '', author: '', hash: 'example-hash', format: 'EPUB', downloadedAt: 1 };
const show = (initialQuery?: string) =>
  render(<BookDiscoveryDialog initialQuery={initialQuery} onClose={vi.fn()} onClip={vi.fn()} />);

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  useLibraryStore.getState().setLibrary([]);
  vi.mocked(readTextFile).mockResolvedValue('{"version":1,"books":[]}');
  vi.mocked(searchByTitle).mockResolvedValue([edition, other]);
  vi.mocked(downloadEdition).mockResolvedValue(path);
  vi.mocked(remove).mockResolvedValue(undefined);
  importBook.mockResolvedValue({ ...localBook });
});
afterEach(cleanup);

it('keeps a requested edition importable when an older shelf match only identifies the work', async () => {
  useLibraryStore.getState().setLibrary([
    {
      ...localBook,
      format: 'EPUB',
      title: edition.title,
      author: edition.author,
      createdAt: 1,
      updatedAt: 1,
    },
  ]);
  localStorage.setItem(
    'readest-personal-shelf-progress-v1',
    JSON.stringify({
      'shelf-entry': { selected: other, hash: localBook.hash },
    }),
  );
  show('Example');
  const pdf = within((await screen.findAllByRole('listitem'))[1]!);
  expect(pdf.getByRole('button', { name: 'Add to bookshelf' })).toBeTruthy();
  expect(pdf.queryByRole('button', { name: 'Read now' })).toBeNull();
});

it('starts with a blank source without a request and hides old results when the input changes', async () => {
  show('');
  const input = screen.getByRole('searchbox');
  expect(searchByTitle).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: 'Example' } });
  fireEvent.submit(input.closest('form')!);
  await screen.findAllByRole('listitem');
  fireEvent.change(input, { target: { value: 'Another work' } });
  expect(screen.queryByRole('listitem')).toBeNull();
  expect(searchByTitle).toHaveBeenCalledTimes(1);
});

it('offers the book page for verification and prevents double-tap downloads while a request is pending', async () => {
  let deny!: (reason: Error) => void;
  vi.mocked(downloadEdition).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        deny = reject;
      }),
  );
  vi.mocked(openWebBrowser).mockResolvedValue({});
  show('Example');
  const row = within((await screen.findAllByRole('listitem'))[0]!);
  const add = row.getByRole('button', { name: 'Add to bookshelf' });
  fireEvent.click(add);
  fireEvent.click(add);
  expect(downloadEdition).toHaveBeenCalledTimes(1);
  expect(add.textContent).toBe('Importing');
  await act(async () => deny(new Error('Catalog access required')));
  await screen.findByText(/verification or sign-in/);
  fireEvent.click(screen.getByRole('button', { name: 'View on Z-Library' }));
  await waitFor(() => expect(openWebBrowser).toHaveBeenCalledWith(edition.url, {}));
  fireEvent.click(row.getByRole('button', { name: 'Add to bookshelf' }));
  await row.findByRole('button', { name: 'Read now' });
});

it('searches the term passed from the library and saves only the selected edition before offering to read it', async () => {
  const view = show('Example');
  const rows = await screen.findAllByRole('listitem');
  expect(searchByTitle).toHaveBeenCalledExactlyOnceWith('Example', expect.any(AbortSignal));
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('Example');
  expect(downloadEdition).not.toHaveBeenCalled();
  fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Add to bookshelf' }));
  const read = await within(rows[0]!).findByRole('button', { name: 'Read now' });
  expect(downloadEdition).toHaveBeenCalledExactlyOnceWith(edition, expect.any(Function));
  expect(importBook).toHaveBeenCalledWith(path, []);
  expect(saveLibraryBooks).toHaveBeenCalledWith([
    { ...localBook, title: 'Example', author: 'Writer' },
  ]);
  expect(remove).toHaveBeenCalledWith(path);
  expect(openWebBrowser).not.toHaveBeenCalled();
  expect(within(rows[1]!).getByRole('button', { name: 'Add to bookshelf' })).toBeTruthy();
  fireEvent.click(read);
  expect(navigateToReader).toHaveBeenCalledWith(expect.anything(), ['example-hash']);

  view.unmount();
  show('Example');
  await screen.findByRole('button', { name: 'Read now' });
  act(() => useLibraryStore.getState().setLibrary([]));
  expect(screen.queryByRole('button', { name: 'Read now' })).toBeNull();
  expect(screen.getAllByRole('button', { name: 'Add to bookshelf' })).toHaveLength(2);
});

it('also imports from the discovery tab and keeps the result available to retry after a failed save', async () => {
  saveLibraryBooks.mockRejectedValueOnce(new Error('disk full'));
  show();
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Writer' } });
  fireEvent.submit(screen.getByRole('searchbox').closest('form')!);
  const row = within((await screen.findAllByRole('listitem'))[1]!);
  fireEvent.click(row.getByRole('button', { name: 'Add to bookshelf' }));
  await waitFor(() => expect(remove).toHaveBeenCalledWith(path));
  expect(screen.queryByRole('button', { name: 'Read now' })).toBeNull();
  fireEvent.click(row.getByRole('button', { name: 'Add to bookshelf' }));
  await row.findByRole('button', { name: 'Read now' });
  expect(downloadEdition).toHaveBeenCalledTimes(2);
  expect(downloadEdition).toHaveBeenCalledWith(other, expect.any(Function));
});

it('keeps a manual book-page action for unavailable downloads and unsupported formats', async () => {
  const unsupported = { ...other, format: 'djvu' };
  vi.mocked(searchByTitle).mockResolvedValue([edition, unsupported]);
  vi.mocked(downloadEdition).mockResolvedValue(null);
  vi.mocked(openWebBrowser).mockResolvedValue({});
  show('Writer');
  const rows = await screen.findAllByRole('listitem');
  expect(within(rows[1]!).queryByRole('button', { name: 'Add to bookshelf' })).toBeNull();
  fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Add to bookshelf' }));
  await screen.findByText(/no direct download/i);
  expect(importBook).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'View on Z-Library' }));
  await waitFor(() => expect(openWebBrowser).toHaveBeenCalledWith(edition.url, {}));
});
