import { createContext, useContext, useEffect, useState, ReactNode } from 'react';
import { useToast } from '@/hooks/use-toast';
import { toast as notice } from 'sonner';
import { watchForUpdates } from '@/lib/sw-update';

interface PWAContextType {
  isOnline: boolean;
  isUpdateAvailable: boolean;
  canInstall: boolean;
  installApp: () => void;
  updateServiceWorker: () => void;
  clearCache: () => Promise<void>;
}

const PWAContext = createContext<PWAContextType | undefined>(undefined);

export function usePWA() {
  const context = useContext(PWAContext);
  if (!context) {
    throw new Error('usePWA must be used within PWAProvider');
  }
  return context;
}

interface PWAProviderProps {
  children: ReactNode;
}

export function PWAProvider({ children }: PWAProviderProps) {
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [isUpdateAvailable, setIsUpdateAvailable] = useState(false);
  const [canInstall, setCanInstall] = useState(false);
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);
  const { toast } = useToast();

  useEffect(() => {
    const handleOnline = async () => {
      setIsOnline(true);
      toast({
        title: 'Back online',
        description: 'Sending anything saved while offline...',
      });
      // Saves made without signal are sent from the header (components/OutboxStatus.tsx)
    };

    const handleOffline = () => {
      setIsOnline(false);
      toast({
        title: 'You are offline',
        description: 'Changes will be saved and synced when you reconnect.',
        variant: 'destructive',
      });
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [toast]);

  useEffect(() => {
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e);
      setCanInstall(true);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    };
  }, []);

  useEffect(() => {
    if ('serviceWorker' in navigator) {
      // A new version took over: say so, and let the person reload when it suits them (an
      // automatic reload could lose unsaved work, such as a paddock being drawn)
      const stopWatching = watchForUpdates(navigator.serviceWorker, () => {
        notice('Pulse has been updated', {
          id: 'pulse-update',
          description: 'Reload to use the latest version.',
          duration: Infinity,
          action: { label: 'Reload', onClick: () => window.location.reload() },
        });
      });


      // sw.js takes over as soon as it's installed, so a worker is rarely left waiting; if one is,
      // updateServiceWorker() lets it take over and the notice above follows
      navigator.serviceWorker.ready.then((registration) => {
        if (registration.waiting) {
          setWaitingWorker(registration.waiting);
          setIsUpdateAvailable(true);
        }
      });
      return stopWatching;
    }
  }, [toast]);

  const installApp = () => {
    if (!deferredPrompt) return;

    deferredPrompt.prompt();
    deferredPrompt.userChoice.then((choiceResult: { outcome: string }) => {
      if (choiceResult.outcome === 'accepted') {
        toast({
          title: 'App installed',
          description: 'Pulse has been added to your home screen.',
        });
      }
      setDeferredPrompt(null);
      setCanInstall(false);
    });
  };

  const updateServiceWorker = () => {
    if (waitingWorker) {
      waitingWorker.postMessage({ type: 'SKIP_WAITING' });
      setIsUpdateAvailable(false);
    }
  };

  const clearCache = async () => {
    if ('serviceWorker' in navigator) {
      const registration = await navigator.serviceWorker.ready;
      if (registration.active) {
        registration.active.postMessage({ type: 'CLEAR_CACHE' });
        toast({
          title: 'Cache cleared',
          description: 'All cached data has been removed.',
        });
      }
    }
  };

  return (
    <PWAContext.Provider
      value={{
        isOnline,
        isUpdateAvailable,
        canInstall,
        installApp,
        updateServiceWorker,
        clearCache,
      }}
    >
      {children}
    </PWAContext.Provider>
  );
}
