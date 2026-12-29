import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { collection, deleteDoc, doc, getDocs, setDoc, writeBatch } from "firebase/firestore";
import { db, authReady } from "./firebase";

/**
 * Synchronise un tableau d'état React avec une collection Firestore.
 *
 * - Au montage : charge les documents existants depuis Firestore.
 *   Si la collection est vide (premier lancement), elle est initialisée
 *   avec les données de démonstration fournies en `initialData`.
 * - À chaque appel du setter renvoyé : met à jour l'état local ET
 *   répercute la différence (ajouts/modifications/suppressions) vers Firestore.
 *
 * Utilisation : remplace `useState<Client[]>(initialClients)` par
 * `useFirestoreCollection<Client>("clients", initialClients)` — le setter
 * renvoyé a exactement la même signature que celui de `useState`, donc
 * tout le code existant (`setClients((p) => [...])`) continue de fonctionner
 * sans modification.
 *
 * Fiabilité des écritures (imports massifs compris) :
 *  - les champs `undefined` sont retirés avant l'envoi (Firestore les refuse et faisait
 *    échouer silencieusement TOUTE la synchronisation d'un import) ;
 *  - les écritures sont groupées par lots de 400 (une seule requête par lot, bien plus rapide
 *    que des centaines d'écritures individuelles) ;
 *  - si un lot échoue, ses documents sont renvoyés un par un pour isoler le(s) document(s) fautif(s) ;
 *  - l'état (en cours / enregistré / échec) est exposé à l'écran via `useSyncStatus()`.
 */

// ── État global de synchronisation (affiché par <SyncStatusBanner />) ──
export interface SyncState { pending: number; error: string | null; savedAt: number }
let syncState: SyncState = { pending: 0, error: null, savedAt: 0 };
const listeners = new Set<() => void>();
function setSyncState(patch: Partial<SyncState>) {
  syncState = { ...syncState, ...patch };
  listeners.forEach((l) => l());
}
export function useSyncStatus(): SyncState {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => syncState,
  );
}
export function dismissSyncError() { setSyncState({ error: null }); }

// Évite de perdre des écritures en cours si l'onglet est fermé / rechargé trop tôt.
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", (e) => {
    if (syncState.pending > 0) { e.preventDefault(); e.returnValue = ""; }
  });
}

/** Retire récursivement les `undefined` (refusés par Firestore) ; ils deviennent `null` dans les tableaux. */
export function cleanForFirestore<V>(value: V): V {
  if (Array.isArray(value)) return value.map((v) => (v === undefined ? null : cleanForFirestore(v))) as unknown as V;
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) out[k] = cleanForFirestore(v);
    }
    return out as V;
  }
  return value;
}

export function useFirestoreCollection<T extends { id: string }>(
  collectionName: string,
  initialData: T[]
): [T[], (updater: T[] | ((prev: T[]) => T[])) => void, boolean] {
  const [items, setItemsState] = useState<T[]>(initialData);
  const [loaded, setLoaded] = useState(false);
  // Copie de référence utilisée pour calculer les différences à synchroniser vers Firestore
  const lastSyncedRef = useRef<T[]>(initialData);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        await authReady;
        if (cancelled) return;
        const snap = await getDocs(collection(db, collectionName));
        if (cancelled) return;
        if (snap.empty) {
          // Première utilisation : on amorce Firestore avec les données de démonstration
          await writeOps(collectionName, initialData.map((item) => ({ kind: "set" as const, id: item.id, data: item })), false);
          lastSyncedRef.current = initialData;
          setItemsState(initialData);
        } else {
          const loadedItems = snap.docs.map((d) => d.data() as T);
          lastSyncedRef.current = loadedItems;
          setItemsState(loadedItems);
        }
      } catch (err) {
        console.error(`[Firestore] Échec du chargement de "${collectionName}" — utilisation des données locales.`, err);
        setSyncState({ error: `Impossible de charger « ${collectionName} » depuis Firebase : ${errMsg(err)}` });
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collectionName]);

  const setItems = (updater: T[] | ((prev: T[]) => T[])) => {
    setItemsState((prev) => {
      const next = typeof updater === "function" ? (updater as (prev: T[]) => T[])(prev) : updater;
      syncToFirestore(collectionName, lastSyncedRef.current, next);
      lastSyncedRef.current = next;
      return next;
    });
  };

  return [items, setItems, loaded];
}

type Op = { kind: "set"; id: string; data: unknown } | { kind: "delete"; id: string };

const BATCH_SIZE = 400; // limite Firestore : 500 opérations par lot
const MAX_DOC_BYTES = 950_000; // limite Firestore : 1 Mo par document

function errMsg(err: unknown): string {
  const e = err as { code?: string; message?: string };
  return [e?.code, e?.message].filter(Boolean).join(" — ") || String(err);
}

// File d'attente par collection : les écritures d'une même collection partent dans l'ordre.
const queues = new Map<string, Promise<void>>();

// Calcule la différence entre deux états d'une collection et répercute uniquement
// les documents ajoutés/modifiés (écriture) ou disparus (suppression) vers Firestore.
function syncToFirestore<T extends { id: string }>(collectionName: string, prev: T[], next: T[]) {
  // Dédoublonnage par id (le dernier gagne) : protège contre un import qui ré-ajouterait des lignes existantes.
  const nextById = new Map<string, T>();
  next.forEach((item) => nextById.set(item.id, item));
  const prevById = new Map(prev.map((item) => [item.id, item]));

  const ops: Op[] = [];
  prevById.forEach((_, id) => { if (!nextById.has(id)) ops.push({ kind: "delete", id }); });
  nextById.forEach((item, id) => {
    const old = prevById.get(id);
    if (!old || JSON.stringify(old) !== JSON.stringify(item)) ops.push({ kind: "set", id, data: item });
  });
  if (ops.length === 0) return;

  setSyncState({ pending: syncState.pending + ops.length });
  const run = (queues.get(collectionName) ?? Promise.resolve()).then(() => writeOps(collectionName, ops));
  queues.set(collectionName, run.catch(() => undefined));
}

async function writeOps(collectionName: string, ops: Op[], alreadyCounted = true) {
  const failures: string[] = [];
  let firstError = "";
  const fail = (id: string, err: unknown) => { failures.push(id); if (!firstError) firstError = errMsg(err); };
  try {
    await authReady;
    // Documents invalides (id vide / avec « / », trop volumineux) : isolés d'emblée, sans bloquer les autres.
    const valid: Op[] = [];
    for (const op of ops) {
      if (!op.id || op.id.includes("/")) { fail(op.id || "(sans id)", "identifiant de document invalide"); continue; }
      if (op.kind === "set") {
        const data = cleanForFirestore(op.data);
        if (JSON.stringify(data).length > MAX_DOC_BYTES) { fail(op.id, "document trop volumineux (> 1 Mo) — probablement une photo en base64"); continue; }
        valid.push({ kind: "set", id: op.id, data });
      } else valid.push(op);
    }
    for (let i = 0; i < valid.length; i += BATCH_SIZE) {
      const chunk = valid.slice(i, i + BATCH_SIZE);
      try {
        const batch = writeBatch(db);
        chunk.forEach((op) => {
          const ref = doc(db, collectionName, op.id);
          if (op.kind === "set") batch.set(ref, op.data as any); else batch.delete(ref);
        });
        await batch.commit();
      } catch (batchErr) {
        // Le lot a échoué : on réessaie document par document pour isoler le(s) fautif(s).
        console.warn(`[Firestore] Lot refusé pour "${collectionName}", nouvel essai document par document.`, batchErr);
        for (const op of chunk) {
          try {
            const ref = doc(db, collectionName, op.id);
            if (op.kind === "set") await setDoc(ref, op.data as any); else await deleteDoc(ref);
          } catch (err) { fail(op.id, err); }
        }
      }
    }
  } catch (err) {
    ops.forEach((op) => fail(op.id, err));
  } finally {
    if (alreadyCounted) setSyncState({ pending: Math.max(0, syncState.pending - ops.length) });
  }
  if (failures.length > 0) {
    console.error(`[Firestore] ${failures.length} document(s) non enregistré(s) dans "${collectionName}" :`, failures.slice(0, 10), firstError);
    setSyncState({ error: `${failures.length} élément(s) n'ont PAS été enregistrés dans Firebase (« ${collectionName} ») : ${firstError}` });
  } else {
    setSyncState({ savedAt: Date.now() });
  }
}
