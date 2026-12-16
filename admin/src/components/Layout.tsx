import { createContext, useContext, useEffect, useState } from 'react';
import { Outlet } from 'react-router-dom';
import Sidebar from './Sidebar';
import BottomTabBar from './BottomTabBar';
import { OfflineBanner } from './OfflineBanner';
import { SearchOverlay } from './SearchOverlay';
import { SummaryProvider } from '@/lib/summary';

interface ShellContextValue {
  openSearch: () => void;
}

const ShellContext = createContext<ShellContextValue>({ openSearch: () => {} });

export function useAdminShell() {
  return useContext(ShellContext);
}

function LayoutInner() {
  const [searchOpen, setSearchOpen] = useState(false);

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
      {/* Pinned to viewport so only <main> scrolls and iOS PWA safe-area is respected */}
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
            className="flex-1 overflow-auto bg-[#FFF8F0] px-4 py-4 lg:px-8 lg:py-7"
            style={{ paddingBottom: 'calc(5.75rem + env(safe-area-inset-bottom))' }}
          >
            <div className="max-w-[1200px] mx-auto lg:pb-6">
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
