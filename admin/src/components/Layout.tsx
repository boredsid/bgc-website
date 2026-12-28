import { createContext, useContext, useEffect, useState } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import Sidebar from './Sidebar';
import BottomTabBar from './BottomTabBar';
import { OfflineBanner } from './OfflineBanner';
import { SearchOverlay } from './SearchOverlay';
import { SummaryProvider } from '@/lib/summary';
import { cn } from '@/lib/utils';

interface ShellContextValue {
  openSearch: () => void;
}

const ShellContext = createContext<ShellContextValue>({ openSearch: () => {} });

export function useAdminShell() {
  return useContext(ShellContext);
}

function LayoutInner() {
  const [searchOpen, setSearchOpen] = useState(false);
  const { pathname } = useLocation();
  // Ask AI fills the screen and scrolls its own conversation, so <main> stays still.
  const fillsScreen = pathname.replace(/\/+$/, '') === '/ask';

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <ShellContext.Provider value={{ openSearch: () => setSearchOpen(true) }}>
      {/* Pinned to viewport so only <main> (or Ask AI's conversation) scrolls and iOS PWA safe-area is respected */}
      <div
        className="fixed inset-0 flex bg-[#FFF8F0] text-[#1A1A1A]"
        style={{ paddingTop: 'env(safe-area-inset-top)' }}
      >
        <div className="hidden lg:flex">
          <Sidebar onOpenSearch={() => setSearchOpen(true)} />
        </div>
        <div className="flex-1 flex flex-col min-w-0">
          <OfflineBanner />
          <main
            className={cn(
              'flex-1 bg-[#FFF8F0] px-4 pt-4 lg:px-8 lg:pt-7',
              fillsScreen
                ? // Bottom padding is the height of BottomTabBar, which is hidden on desktop.
                  'min-h-0 flex flex-col overflow-hidden pb-[calc(57px+max(0.75rem,env(safe-area-inset-bottom)))] lg:pb-0'
                : 'overflow-auto pb-[calc(5.75rem+env(safe-area-inset-bottom))]',
            )}
          >
            <div className={cn('w-full max-w-[1200px] mx-auto', fillsScreen ? 'flex-1 min-h-0 flex flex-col' : 'lg:pb-6')}>
              <Outlet />
            </div>
          </main>
          <BottomTabBar />
        </div>
      </div>

      <SearchOverlay open={searchOpen} onClose={() => setSearchOpen(false)} />
    </ShellContext.Provider>
  );
}

export default function Layout() {
  return (
    <SummaryProvider>
      <LayoutInner />
    </SummaryProvider>
  );
}
