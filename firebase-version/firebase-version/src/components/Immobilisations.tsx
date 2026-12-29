import { useMemo, useState } from 'react';
import { useVehicles } from '../store/VehicleStore';
import { usePersistedState } from '../hooks/usePersistedState';
import { Plus, Printer, Search, Pencil, X, AlertTriangle, Upload, Info } from 'lucide-react';
import { getCell, parseAmount, readTabularFile, findVehicleByPlate } from '../utils/excelIO';
import DeleteGuardButton from './DeleteGuardButton';
import SortDateButton, { type SortOrder } from './SortDateButton';
import type { ImmobilisationRecord } from '../types/immobilisations';
import SearchableSelect from './SearchableSelect';
import ResetFiltersButton from './ResetFiltersButton';

export type { ImmobilisationRecord };

function fmtDate(d: string) { if (!d) return '—'; return new Date(d).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' }); }
function fmtMoney(n: number) { return n.toLocaleString('fr-FR') + ' FCFA'; }

function daysBetween(start: string, end: string) {
  if (!start) return 0;
  const e = end ? new Date(end) : new Date();
  return Math.max(0, Math.ceil((e.getTime() - new Date(start).getTime()) / 86400000));
}

const STATUT_COLORS: Record<string, string> = {
  'En cours': 'bg-amber-100 text-amber-700',
  'Terminé': 'bg-green-100 text-green-700',
  'En attente pièces': 'bg-red-100 text-red-700',
};

export default function Immobilisations() {
  // Source unique de vérité : le store central (plus de localStorage local à
  // ce composant), pour que Véhicules et Tableau de bord soient toujours à jour.
  const { vehicles, immobilisations: records, addImmobilisation, updateImmobilisation, deleteImmobilisation, importImmobilisations } = useVehicles();
  const [showForm, setShowForm] = usePersistedState('fleetgest_draft_immob_form_open', false);
  const [editRecordId, setEditRecordId] = usePersistedState<string | null>('fleetgest_draft_immob_edit_id', null);
  const [search, setSearch] = usePersistedState('fleetgest_filter_immob_search', '');
  const [periodFrom, setPeriodFrom] = usePersistedState('fleetgest_filter_immob_from', '');
  const [periodTo, setPeriodTo] = usePersistedState('fleetgest_filter_immob_to', '');
  const [sortOrder, setSortOrder] = usePersistedState<SortOrder>('fleetgest_sort_immob_date', 'desc');

  const vehicleById = useMemo(() => new Map(vehicles.map(v => [v.id, v])), [vehicles]);

  // Garages déjà saisis, proposés automatiquement dans le formulaire (sans doublons,
  // insensible à la casse, triés par ordre alphabétique).
  const knownGarages = useMemo(() => {
    const m = new Map<string, string>();
    records.forEach(r => { const g = r.garage?.trim(); if (g && !m.has(g.toLowerCase())) m.set(g.toLowerCase(), g); });
    return Array.from(m.values()).sort((x, y) => x.localeCompare(y, 'fr'));
  }, [records]);

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    return records.filter(r => {
      const v = vehicleById.get(r.vehicleId);
      const matchSearch = !q || r.garage.toLowerCase().includes(q) || r.travaux.toLowerCase().includes(q) || v?.numero_immatriculation.toLowerCase().includes(q);
      const matchFrom = !periodFrom || r.date_entree >= periodFrom;
      const matchTo = !periodTo || r.date_entree <= periodTo;
      return matchSearch && matchFrom && matchTo;
    }).sort((a, b) => sortOrder === 'asc' ? new Date(a.date_entree).getTime() - new Date(b.date_entree).getTime() : new Date(b.date_entree).getTime() - new Date(a.date_entree).getTime());
  }, [records, search, vehicleById, periodFrom, periodTo, sortOrder]);

  const stats = useMemo(() => {
    const enCours = records.filter(r => r.statut !== 'Terminé').length;
    const termines = records.filter(r => r.statut === 'Terminé').length;
    const dureeMoyenne = records.filter(r => r.statut === 'Terminé' && r.date_sortie_reelle).length > 0
      ? Math.round(records.filter(r => r.statut === 'Terminé' && r.date_sortie_reelle).reduce((s, r) => s + daysBetween(r.date_entree, r.date_sortie_reelle), 0) / records.filter(r => r.statut === 'Terminé' && r.date_sortie_reelle).length)
      : 0;
    const coutTotal = records.reduce((s, r) => s + (r.cout_final || r.cout_estime), 0);
    return { enCours, termines, dureeMoyenne, coutTotal };
  }, [records]);

  // ── Import Excel / CSV ──
  // Colonnes : Immatriculation | Garage | Date entrée | Date sortie prévue | Date sortie réelle | Travaux | Statut | Coût estimé | Coût final | Observations
  const [importMessage, setImportMessage] = useState('');
  const [importPreview, setImportPreview] = useState<ImmobilisationRecord[]>([]);
  const buildImmoFromRow = (row: Record<string, unknown>, index: number): ImmobilisationRecord | null => {
    const plate = getCell(row, ['immatriculation', 'numero_immatriculation', 'plaque', 'véhicule', 'vehicule']);
    const vehicle = findVehicleByPlate(vehicles, plate);
    if (!vehicle) return null; // une immobilisation doit être rattachée à un véhicule du parc
    const statuts: ImmobilisationRecord['statut'][] = ['En cours', 'Terminé', 'En attente pièces'];
    const statutRaw = getCell(row, ['statut']);
    const dateSortieReelle = getCell(row, ['date sortie réelle', 'date sortie reelle', 'date_sortie_reelle', 'date de sortie']);
    return {
      id: 'imm-import-' + Date.now() + '-' + index,
      vehicleId: vehicle.id,
      garage: getCell(row, ['garage']),
      date_entree: getCell(row, ['date entrée', 'date entree', 'date_entree', 'date']) || new Date().toISOString().slice(0, 10),
      date_sortie_prevue: getCell(row, ['date sortie prévue', 'date sortie prevue', 'date_sortie_prevue']),
      date_sortie_reelle: dateSortieReelle,
      travaux: getCell(row, ['travaux', 'description']),
      statut: statuts.find(x => x.toLowerCase() === statutRaw.toLowerCase()) || (dateSortieReelle ? 'Terminé' : 'En cours'),
      cout_estime: parseAmount(getCell(row, ['coût estimé', 'cout estime', 'cout_estime'])),
      cout_final: parseAmount(getCell(row, ['coût final', 'cout final', 'cout_final'])),
      observations: getCell(row, ['observations', 'notes']),
    };
  };
  const processImportFile = async (file: File) => {
    setImportMessage('Traitement du fichier en cours...'); setImportPreview([]);
    try {
      const rows = await readTabularFile(file);
      const imported = rows.map((r, i) => buildImmoFromRow(r, i)).filter((x): x is ImmobilisationRecord => Boolean(x));
      const ignored = rows.length - imported.length;
      setImportPreview(imported);
      setImportMessage(imported.length > 0
        ? `${imported.length} dossier(s) valide(s) détecté(s)${ignored > 0 ? ` — ${ignored} ligne(s) ignorée(s) (immatriculation absente ou inconnue du parc)` : ''}.`
        : 'Aucune ligne valide : la colonne « Immatriculation » doit correspondre à un véhicule du parc.');
    } catch (error) { setImportMessage('Erreur : ' + (error as Error).message); }
  };
  const confirmImport = () => {
    importImmobilisations(importPreview);
    setImportMessage(`${importPreview.length} dossier(s) importé(s) avec succès.`);
    setImportPreview([]);
  };

  const handleSave = (data: Omit<ImmobilisationRecord, 'id'>, id?: string) => {
    if (id) updateImmobilisation(id, data);
    else addImmobilisation({ ...data, id: 'imm' + Date.now() });
    setShowForm(false); setEditRecordId(null);
    // Le véhicule concerné passe automatiquement en "En maintenance" si le
    // dossier n'est pas "Terminé", ou repasse "Actif" s'il n'a plus aucun
    // dossier actif — cf. menu Véhicules et Tableau de bord (mise à jour
    // automatique et instantanée via le store central, aucune action requise).
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between rounded-xl bg-white p-6 shadow-sm print:hidden">
        <div><h2 className="text-2xl font-bold text-slate-900">Suivi des Immo-Garages Extérieurs</h2><p className="mt-1 text-sm text-slate-500">Suivi des véhicules en garage : durée, travaux, coûts</p></div>
        <div className="flex gap-2">
          <button onClick={() => { setEditRecordId(null); setShowForm(true); }} className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700"><Plus className="h-4 w-4" /> Nouvelle entrée</button>
          <label className="inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white p-2 text-slate-600 hover:bg-slate-50 cursor-pointer" title="Importer"><Upload className="h-4 w-4" /><input type="file" accept=".csv,.xls,.xlsx" className="hidden" onChange={(event) => { const f = event.target.files?.[0]; if (f) processImportFile(f); event.target.value = ''; }} /></label>
          <button onClick={() => window.print()} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50"><Printer className="h-4 w-4" /> Imprimer</button>
        </div>
      </div>

      {importMessage && <p className="rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-600 print:hidden">{importMessage}</p>}
      {importPreview.length > 0 && (
        <div className="flex items-center justify-between rounded-lg bg-emerald-50 px-4 py-3 print:hidden">
          <span className="text-sm text-emerald-800">{importPreview.length} dossier(s) prêt(s)</span>
          <button onClick={confirmImport} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700">Confirmer l'import</button>
        </div>
      )}

      <div className="flex items-start gap-2 rounded-lg border border-blue-100 bg-blue-50 px-4 py-3 text-xs text-blue-800 print:hidden">
        <Info className="mt-0.5 h-4 w-4 flex-shrink-0" />
        <p>Un véhicule ayant un dossier « En cours » ou « En attente pièces » passe automatiquement au statut <strong>En maintenance</strong> dans le menu Véhicules ; il repasse « Actif » dès que le dossier est marqué <strong>Terminé</strong> (et qu'aucun autre dossier actif ne le concerne).</p>
      </div>

      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-[10px] uppercase text-slate-500">En cours</p><p className="mt-1 text-2xl font-bold text-amber-600">{stats.enCours}</p></div>
        <div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-[10px] uppercase text-slate-500">Terminés</p><p className="mt-1 text-2xl font-bold text-green-600">{stats.termines}</p></div>
        <div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-[10px] uppercase text-slate-500">Durée moy. (jours)</p><p className="mt-1 text-2xl font-bold text-blue-600">{stats.dureeMoyenne}</p></div>
        <div className="rounded-xl border border-slate-200 bg-white p-4"><p className="text-[10px] uppercase text-slate-500">Coût total</p><p className="mt-1 text-2xl font-bold text-slate-900">{fmtMoney(stats.coutTotal)}</p></div>
      </div>

      <div className="flex flex-wrap items-end gap-3 print:hidden">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Rechercher garage, véhicule, travaux…" className="w-full rounded-lg border border-slate-300 py-2.5 pl-10 pr-4 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" />
        </div>
        <label className="block text-xs font-medium text-slate-600">Du<input type="date" value={periodFrom} onChange={e => setPeriodFrom(e.target.value)} className="mt-1 block rounded-lg border border-slate-300 px-3 py-2 text-sm" /></label>
        <label className="block text-xs font-medium text-slate-600">Au<input type="date" value={periodTo} onChange={e => setPeriodTo(e.target.value)} className="mt-1 block rounded-lg border border-slate-300 px-3 py-2 text-sm" /></label>
        {(search || periodFrom || periodTo) && (
          <ResetFiltersButton onClick={() => { setSearch(''); setPeriodFrom(''); setPeriodTo(''); }} />
        )}
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200 text-sm">
            <thead className="bg-slate-50"><tr>{['Véhicule', 'Garage', 'Travaux', '', 'Sortie prévue', 'Sortie réelle', 'Durée', 'Coût', 'Statut', ''].map((h, i) => <th key={h + i} className="px-3 py-3 text-left text-[10px] font-semibold uppercase tracking-wider text-slate-500">{i === 3 ? <span className="flex items-center gap-1.5 normal-case">Entrée<SortDateButton order={sortOrder} onToggle={() => setSortOrder(o => o === 'asc' ? 'desc' : 'asc')} /></span> : h}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? <tr><td colSpan={10} className="py-10 text-center text-slate-400">Aucune immobilisation</td></tr> :
                filtered.map(r => {
                  const v = vehicleById.get(r.vehicleId);
                  const jours = daysBetween(r.date_entree, r.date_sortie_reelle || '');
                  const depassement = r.date_sortie_prevue && !r.date_sortie_reelle && new Date() > new Date(r.date_sortie_prevue);
                  return (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-semibold text-emerald-600">{v?.numero_immatriculation || '—'}<p className="text-[10px] text-slate-500">{v?.marque} {v?.type_commercial}</p></td>
                      <td className="px-3 py-2 text-xs font-medium">{r.garage}</td>
                      <td className="px-3 py-2 text-xs max-w-[200px] truncate" title={r.travaux}>{r.travaux}</td>
                      <td className="px-3 py-2 text-xs">{fmtDate(r.date_entree)}</td>
                      <td className="px-3 py-2 text-xs">{fmtDate(r.date_sortie_prevue)}</td>
                      <td className="px-3 py-2 text-xs">{r.date_sortie_reelle ? fmtDate(r.date_sortie_reelle) : <span className="text-amber-600 font-semibold">En garage</span>}</td>
                      <td className="px-3 py-2 text-xs">
                        <span className={`font-bold ${depassement ? 'text-red-600' : 'text-slate-700'}`}>{jours} j</span>
                        {depassement && <AlertTriangle className="ml-1 inline h-3 w-3 text-red-500" />}
                      </td>
                      <td className="px-3 py-2 text-xs font-semibold">{fmtMoney(r.cout_final || r.cout_estime)}</td>
                      <td className="px-3 py-2"><span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ${STATUT_COLORS[r.statut]}`}>{r.statut}</span></td>
                      <td className="px-3 py-2 print:hidden">
                        <div className="flex gap-1">
                          <button onClick={() => { setEditRecordId(r.id); setShowForm(true); }} className="p-1 text-slate-400 hover:text-blue-600"><Pencil className="h-3.5 w-3.5" /></button>
                          <DeleteGuardButton
                            module="immobilisations"
                            recordId={r.id}
                            label={`l'immobilisation de ${v?.numero_immatriculation || 'ce véhicule'} (${r.garage})`}
                            onDelete={() => deleteImmobilisation(r.id)}
                            className="p-1 text-slate-400 hover:text-red-600"
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </div>

      {showForm && <ImmobilisationFormModal record={records.find(r => r.id === editRecordId)} vehicles={vehicles} knownGarages={knownGarages} onSave={handleSave} onClose={() => { setShowForm(false); setEditRecordId(null); }} />}
    </div>
  );
}

function ImmobilisationFormModal({ record, vehicles, knownGarages, onSave, onClose }: { record?: ImmobilisationRecord; vehicles: { id: string; numero_immatriculation: string }[]; knownGarages: string[]; onSave: (data: Omit<ImmobilisationRecord, 'id'>, id?: string) => void; onClose: () => void }) {
  const draftKey = record ? `fleetgest_draft_immob_edit_${record.id}` : 'fleetgest_draft_immob_new';
  const [f, setF] = usePersistedState(draftKey, {
    vehicleId: record?.vehicleId || vehicles[0]?.id || '', garage: record?.garage || '', date_entree: record?.date_entree || new Date().toISOString().slice(0, 10),
    date_sortie_prevue: record?.date_sortie_prevue || '', date_sortie_reelle: record?.date_sortie_reelle || '', travaux: record?.travaux || '',
    statut: (record?.statut || 'En cours') as ImmobilisationRecord['statut'], cout_estime: record?.cout_estime || 0, cout_final: record?.cout_final || 0, observations: record?.observations || '',
  });
  const [obsError, setObsError] = useState(false);
  const up = (k: string, v: string | number) => setF(p => ({ ...p, [k]: v }));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!f.observations.trim()) { setObsError(true); return; }
    try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
    onSave(f, record?.id);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white shadow-2xl">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b bg-white px-6 py-4"><h3 className="text-lg font-bold">{record ? 'Modifier' : 'Nouvelle immobilisation'}</h3><button onClick={onClose} className="p-1.5 text-slate-400 hover:text-slate-700"><X className="h-5 w-5" /></button></div>
        <form onSubmit={handleSubmit} className="grid grid-cols-2 gap-4 p-6">
          <label className="block text-xs font-medium text-slate-600">Véhicule<SearchableSelect value={f.vehicleId} onChange={v => up('vehicleId', v)} placeholder="Sélectionner un véhicule" options={vehicles.map(v => ({ value: v.id, label: v.numero_immatriculation }))} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" /></label>
          <label className="block text-xs font-medium text-slate-600">Garage<input list="immob-garages" autoComplete="off" value={f.garage} onChange={e => up('garage', e.target.value)} placeholder="Nom du garage…" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" /><datalist id="immob-garages">{knownGarages.map(g => <option key={g} value={g} />)}</datalist></label>
          <label className="block text-xs font-medium text-slate-600">Date d'entrée<input type="date" value={f.date_entree} onChange={e => up('date_entree', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" /></label>
          <label className="block text-xs font-medium text-slate-600">Date sortie prévue<input type="date" value={f.date_sortie_prevue} onChange={e => up('date_sortie_prevue', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" /></label>
          <label className="block text-xs font-medium text-slate-600">Date sortie réelle<input type="date" value={f.date_sortie_reelle} onChange={e => up('date_sortie_reelle', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" /></label>
          <label className="block text-xs font-medium text-slate-600">Statut<select value={f.statut} onChange={e => up('statut', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"><option value="En cours">En cours</option><option value="Terminé">Terminé</option><option value="En attente pièces">En attente pièces</option></select></label>
          <label className="col-span-2 block text-xs font-medium text-slate-600">Travaux en cours / effectués<textarea value={f.travaux} onChange={e => up('travaux', e.target.value)} rows={2} placeholder="Décrivez les travaux…" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" /></label>
          <label className="block text-xs font-medium text-slate-600">Coût estimé (FCFA)<input type="number" value={f.cout_estime} onChange={e => up('cout_estime', Number(e.target.value))} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" /></label>
          <label className="block text-xs font-medium text-slate-600">Coût final (FCFA)<input type="number" value={f.cout_final} onChange={e => up('cout_final', Number(e.target.value))} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" /></label>
          <label className="col-span-2 block text-xs font-medium text-slate-600">
            Observations <span className="text-red-500">*</span>
            <textarea
              required
              value={f.observations}
              onChange={e => { up('observations', e.target.value); if (obsError && e.target.value.trim()) setObsError(false); }}
              rows={2}
              placeholder="Champ obligatoire — précisez le contexte, la cause, ou toute information utile…"
              className={`mt-1 w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-1 ${obsError ? 'border-red-400 focus:border-red-500 focus:ring-red-500' : 'border-slate-300 focus:border-emerald-500 focus:ring-emerald-500'}`}
            />
            {obsError && <span className="mt-1 block text-[11px] font-normal text-red-600">Ce champ est obligatoire.</span>}
          </label>
          <div className="col-span-2 flex justify-end gap-3 border-t pt-4">
            <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-5 py-2 text-sm text-slate-600 hover:bg-slate-50">Annuler</button>
            <button type="submit" className="rounded-lg bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-700">{record ? 'Mettre à jour' : 'Enregistrer'}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
