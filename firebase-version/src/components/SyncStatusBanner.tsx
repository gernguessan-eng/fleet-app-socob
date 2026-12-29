import { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, AlertTriangle, X } from 'lucide-react';
import { dismissSyncError, useSyncStatus } from '../firestoreSync';

/** Petit indicateur en bas à droite : enregistrement Firebase en cours / terminé / échec. */
export default function SyncStatusBanner() {
  const { pending, error, savedAt } = useSyncStatus();
  const [showSaved, setShowSaved] = useState(false);

  useEffect(() => {
    if (!savedAt) return;
    setShowSaved(true);
    const t = setTimeout(() => setShowSaved(false), 3000);
    return () => clearTimeout(t);
  }, [savedAt]);

  if (error) {
    return (
      <div className="fixed bottom-4 right-4 z-[60] flex max-w-sm items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 shadow-lg print:hidden" role="alert">
        <AlertTriangle className="mt-0.5 h-5 w-5 flex-shrink-0" />
        <div className="flex-1">
          <p className="font-semibold">Enregistrement Firebase incomplet</p>
          <p className="mt-1 break-words text-xs">{error}</p>
        </div>
        <button onClick={dismissSyncError} className="rounded p-1 hover:bg-red-100" aria-label="Fermer"><X className="h-4 w-4" /></button>
      </div>
    );
  }
  if (pending > 0) {
    return (
      <div className="fixed bottom-4 right-4 z-[60] flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700 shadow-lg print:hidden">
        <Loader2 className="h-4 w-4 animate-spin" /> Enregistrement dans Firebase… ({pending})
      </div>
    );
  }
  if (showSaved) {
    return (
      <div className="fixed bottom-4 right-4 z-[60] flex items-center gap-2 rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800 shadow-lg print:hidden">
        <CheckCircle2 className="h-4 w-4" /> Enregistré dans Firebase
      </div>
    );
  }
  return null;
}
