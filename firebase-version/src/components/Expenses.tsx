import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, Paperclip, Plus, Search, Upload, Pencil, Printer, TrendingUp, X, Wrench } from 'lucide-react';
import { isMaintenanceDerivedExpense } from '../utils/maintenance';
import { readTabularFile, findVehicleByPlate } from '../utils/excelIO';
import * as XLSX from 'xlsx';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend, LabelList } from 'recharts';
import { useVehicles } from '../store/VehicleStore';
import { useAuth } from '../store/AuthContext';
import DeleteGuardButton from './DeleteGuardButton';
import { usePersistedState } from '../hooks/usePersistedState';
import SortDateButton, { type SortOrder } from './SortDateButton';
import type { ExpenseCategory, ExpenseRecord } from '../types';
import SuggestInput from './SuggestInput';
import { uniqueValues } from '../utils/suggestions';
import SearchableSelect from './SearchableSelect';
import ResetFiltersButton from './ResetFiltersButton';

const categoryOptions: ExpenseCategory[] = [
  'Carburant', 'Entretien', 'Réparation', 'Assurance', 'Vignette',
  'Péage', 'Parking', 'Lavage', 'Amende', 'Pièces', 'Autre',
];

const PAYMENT_OPTIONS = ['Espèces', 'Chèque', 'BC', 'Virement', 'Carte', 'Carte carburant', 'Mobile Money'];

function formatMoney(value: number) { return value.toLocaleString('fr-FR') + ' FCFA'; }
function formatDate(value: string) { if (!value) return '-'; return new Date(value).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' }); }
function getCell(row: Record<string, unknown>, keys: string[]) {
  const n = Object.entries(row).reduce<Record<string, unknown>>((a, [k, v]) => { a[k.trim().toLowerCase()] = v; return a; }, {});
  for (const k of keys) { const v = n[k.trim().toLowerCase()]; if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim(); }
  return '';
}
function parseAmount(value: string) { const c = value.replace(/\s/g, '').replace(',', '.').replace(/[A-Za-z]/g, ''); return Number(c) || 0; }

export default function Expenses() {
  const { vehicles, expenseRecords, addExpenseRecord, updateExpenseRecord, importExpenseRecords, deleteExpenseRecord } = useVehicles();
  const { canDeleteExpenses } = useAuth();
  const [showForm, setShowForm] = usePersistedState('fleetgest_draft_expense_form_open', false);
  const [editingExpenseId, setEditingExpenseId] = usePersistedState<string | null>('fleetgest_draft_expense_edit_id', null);
  const editingExpense = editingExpenseId ? expenseRecords.find(e => e.id === editingExpenseId) : undefined;
  const [search, setSearch] = usePersistedState('fleetgest_filter_expenses_search', '');
  const [filterCategory, setFilterCategory] = usePersistedState('fleetgest_filter_expenses_category', '');
  const [filterVehicle, setFilterVehicle] = usePersistedState('fleetgest_filter_expenses_vehicle', '');
  const [periodFrom, setPeriodFrom] = usePersistedState('fleetgest_filter_expenses_from', '');
  const [periodTo, setPeriodTo] = usePersistedState('fleetgest_filter_expenses_to', '');
  const [sortOrder, setSortOrder] = usePersistedState<SortOrder>('fleetgest_sort_expenses_date', 'desc');
  const [importMessage, setImportMessage] = useState('');
  const [preview, setPreview] = useState<ExpenseRecord[]>([]);
  const vehicleById = useMemo(() => new Map(vehicles.map((v) => [v.id, v])), [vehicles]);

  const filteredExpenses = useMemo(() => expenseRecords.filter((expense) => {
    const vehicle = vehicleById.get(expense.vehicleId);
    const text = `${expense.libelle} ${expense.categorie} ${expense.fournisseur} ${expense.numero_piece} ${vehicle?.numero_immatriculation ?? ''} ${expense.vehicule_libre ?? ''}`.toLowerCase();
    const matchSearch = !search || text.includes(search.toLowerCase());
    const matchCat = !filterCategory || expense.categorie === filterCategory;
    const matchVeh = !filterVehicle || (filterVehicle === '__sans_vehicule__' ? !expense.vehicleId : expense.vehicleId === filterVehicle);
    const matchFrom = !periodFrom || expense.date >= periodFrom;
    const matchTo = !periodTo || expense.date <= periodTo;
    return matchSearch && matchCat && matchVeh && matchFrom && matchTo;
  }).sort((a, b) => sortOrder === 'asc' ? new Date(a.date).getTime() - new Date(b.date).getTime() : new Date(b.date).getTime() - new Date(a.date).getTime()), [expenseRecords, filterCategory, filterVehicle, search, vehicleById, periodFrom, periodTo, sortOrder]);

  // Historique des fournisseurs déjà saisis, pour une saisie intuitive (autocomplétion)
  const knownSuppliers = useMemo(() => uniqueValues(expenseRecords.map(e => e.fournisseur)), [expenseRecords]);
  const knownLibelles = useMemo(() => uniqueValues(expenseRecords.map(e => e.libelle)), [expenseRecords]);
  // Modes de paiement « Autre (préciser) » déjà saisis : reproposés
  const knownFreeVehicles = useMemo(() => uniqueValues(expenseRecords.map(e => e.vehicule_libre ?? '')), [expenseRecords]);
  const knownPaiements = useMemo(() => uniqueValues(expenseRecords.map(e => e.mode_paiement), { exclude: [...PAYMENT_OPTIONS, 'Autre'] }), [expenseRecords]);

  // KPI : tous calculés sur les dépenses FILTRÉES (recherche, catégorie, véhicule, période),
  // pour qu'ils suivent les filtres. Le total général (sans filtre) reste affiché en sous-texte.
  const totalFiltered = filteredExpenses.reduce((sum, e) => sum + e.montant, 0);
  const totalAll = expenseRecords.reduce((sum, e) => sum + e.montant, 0);
  const isFiltered = filteredExpenses.length !== expenseRecords.length;
  const distinctVehiclesFiltered = new Set(filteredExpenses.map(e => vehicleById.has(e.vehicleId) ? e.vehicleId : `libre:${(e.vehicule_libre || '').trim().toLowerCase()}`)).size;
  const avgPerVehicleFiltered = distinctVehiclesFiltered > 0 ? Math.round(totalFiltered / distinctVehiclesFiltered) : 0;
  const distinctMonthsFiltered = new Set(filteredExpenses.filter(e => e.date).map(e => e.date.slice(0, 7))).size;
  const monthlyAverage = distinctMonthsFiltered > 0 ? Math.round(totalFiltered / distinctMonthsFiltered) : 0;
  const monthlyExpenseEvolution = useMemo(() => {
    const map = new Map<string, number>();
    filteredExpenses.forEach((e) => { if (!e.date) return; const d = new Date(e.date); const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; map.set(key, (map.get(key) || 0) + e.montant); });
    const labels = ['Jan', 'Fév', 'Mar', 'Avr', 'Mai', 'Juin', 'Juil', 'Aoû', 'Sep', 'Oct', 'Nov', 'Déc'];
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0])).slice(-12).map(([key, montant]) => { const [year, month] = key.split('-'); return { mois: `${labels[Number(month) - 1]} ${year.slice(-2)}`, montant }; });
  }, [filteredExpenses]);

  const handleEdit = (expense: ExpenseRecord) => { setEditingExpenseId(expense.id); setShowForm(true); };
  const handleAddNew = () => { setEditingExpenseId(null); setShowForm(true); };

  const handleSaveExpense = (data: Omit<ExpenseRecord, 'id'>, id?: string) => {
    if (id) updateExpenseRecord(id, data);
    else addExpenseRecord({ ...data, id: 'e' + Date.now() });
    setShowForm(false);
    setEditingExpenseId(null);
  };

  const handlePrint = () => window.print();
  const exportExcel = () => {
    const rows = filteredExpenses.map(e => { const v = vehicleById.get(e.vehicleId); return { 'Date': e.date, 'Véhicule': v?.numero_immatriculation || e.vehicule_libre || '', 'Catégorie': e.categorie, 'Libellé': e.libelle, 'Montant (FCFA)': e.montant, 'Fournisseur': e.fournisseur, 'Paiement': e.mode_paiement, 'N° pièce': e.numero_piece, 'Notes': e.notes }; });
    const ws = XLSX.utils.json_to_sheet(rows); const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Dépenses'); XLSX.writeFile(wb, 'depenses_vehicules.xlsx');
  };
  const importPreview = () => { importExpenseRecords(preview); setImportMessage(`${preview.length} dépense(s) importée(s) avec succès.`); setPreview([]); };

  const buildExpenseFromRow = (row: Record<string, unknown>, index: number): ExpenseRecord | null => {
    const plate = getCell(row, ['immatriculation', 'numero_immatriculation', 'plaque', 'vehicule', 'véhicule']);
    const vehicle = findVehicleByPlate(vehicles, plate);
    const rawCategory = getCell(row, ['categorie', 'catégorie', 'type', 'nature']);
    const categorie = categoryOptions.includes(rawCategory as ExpenseCategory) ? (rawCategory as ExpenseCategory) : 'Autre';
    const montant = parseAmount(getCell(row, ['montant', 'cout', 'coût', 'prix', 'amount']));
    if (!montant) return null;
    const dateExpense = getCell(row, ['date', 'date_depense', 'date_dépense']) || new Date().toISOString().slice(0, 10);
    const rawNotes = getCell(row, ['notes', 'observation', 'observations']);
    // Le véhicule n'est plus obligatoire : une dépense sans véhicule reconnu est importée quand
    // même (vehicleId vide), et si un nom de véhicule était mentionné sans être reconnu, on le
    // garde dans les notes pour ne pas perdre l'information.
    const notes = rawNotes;
    return { id: 'e-import-' + Date.now() + '-' + index, vehicleId: vehicle?.id || '', vehicule_libre: vehicle ? '' : plate, date: dateExpense, categorie, libelle: getCell(row, ['libelle', 'libellé', 'description', 'objet']) || categorie, montant, fournisseur: getCell(row, ['fournisseur', 'garage', 'station', 'prestataire']), mode_paiement: getCell(row, ['mode_paiement', 'paiement', 'mode']) || 'Non précisé', numero_piece: getCell(row, ['numero_piece', 'n_piece', 'facture', 'recu', 'reçu']), justificatif_nom: getCell(row, ['justificatif', 'piece_jointe', 'pièce_jointe']), notes, date_entretien: categorie === 'Entretien' ? (getCell(row, ['date_entretien', 'date entretien']) || dateExpense) : '', kilometrage_entretien: categorie === 'Entretien' ? parseAmount(getCell(row, ['kilometrage_entretien', 'kilometrage', 'kilométrage', 'km_entretien', 'km'])) : 0 };
  };

  const processImportFile = async (file: File) => {
    setImportMessage('Traitement du fichier en cours...'); setPreview([]);
    try {
      const rows = await readTabularFile(file);
      const imported = rows.map((row, index) => buildExpenseFromRow(row, index)).filter((e): e is ExpenseRecord => Boolean(e));
      setPreview(imported);
      setImportMessage(imported.length > 0 ? `${imported.length} dépense(s) valide(s) détectée(s).` : 'Aucune dépense valide détectée.');
    } catch (error) { setImportMessage('Erreur: ' + (error as Error).message); }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between rounded-xl bg-white p-6 shadow-sm print:hidden">
        <div><h2 className="text-2xl font-bold text-slate-900">Dépenses véhicules</h2><p className="mt-1 text-sm text-slate-500">Saisissez et suivez toutes les dépenses par véhicule.</p></div>
        <div className="flex flex-wrap items-center gap-2">
          <button onClick={handleAddNew} className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700"><Plus className="h-4 w-4" /> Ajouter une dépense</button>
          <label className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50 cursor-pointer" title="Importer">
            <Upload className="h-4 w-4" /> Importer
            <input type="file" accept=".csv,.xls,.xlsx" className="hidden" onChange={(event) => event.target.files?.[0] && processImportFile(event.target.files[0])} />
          </label>
          <button onClick={exportExcel} className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-50" title="Exporter"><Download className="h-4 w-4" /> Exporter</button>
          <button onClick={handlePrint} className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700"><Printer className="h-4 w-4" /> Imprimer</button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-4">
        {[
          { label: isFiltered ? 'Dépenses (filtre actif)' : 'Dépenses totales', value: formatMoney(totalFiltered), sub: isFiltered ? `sur ${formatMoney(totalAll)} au total` : `${filteredExpenses.length} ligne(s)` },
          { label: 'Moyenne par véhicule', value: formatMoney(avgPerVehicleFiltered), sub: `${distinctVehiclesFiltered} véhicule(s) concerné(s)` },
          { label: 'Moyenne mensuelle', value: formatMoney(monthlyAverage), sub: `sur ${distinctMonthsFiltered} mois` },
          { label: 'Nombre de dépenses', value: String(filteredExpenses.length), sub: isFiltered ? `sur ${expenseRecords.length} au total` : 'toutes dépenses' },
        ].map(k => <div key={k.label} className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm"><p className="text-xs font-medium uppercase tracking-wide text-slate-500">{k.label}</p><p className="mt-2 text-xl font-bold text-slate-900">{k.value}</p><p className="mt-1 text-[11px] text-slate-400">{k.sub}</p></div>)}
      </div>

      {importMessage && <p className="rounded-lg bg-slate-50 px-4 py-3 text-sm text-slate-600 print:hidden">{importMessage}</p>}
      {preview.length > 0 && <div className="rounded-lg bg-emerald-50 px-4 py-3 flex items-center justify-between print:hidden"><span className="text-sm text-emerald-800">{preview.length} dépense(s) prête(s)</span><button onClick={importPreview} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700">Importer</button></div>}

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="border-b border-slate-200 p-4 print:hidden">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <h3 className="text-base font-semibold text-slate-800">Détail des écritures</h3>
              <SortDateButton order={sortOrder} onToggle={() => setSortOrder(o => o === 'asc' ? 'desc' : 'asc')} />
            </div>
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Rechercher..." className="w-full rounded-lg border border-slate-300 py-2.5 pl-10 pr-4 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" />
              </div>
              <SearchableSelect value={filterVehicle} onChange={setFilterVehicle} aria-label="Filtrer par véhicule" emptyLabel="Tous les véhicules" options={[{ value: '__sans_vehicule__', label: 'Sans véhicule' }, ...vehicles.map(v => ({ value: v.id, label: v.numero_immatriculation, hint: `${v.marque} ${v.type_commercial}`.trim() }))]} className="min-w-[200px] rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" />
              <select value={filterCategory} onChange={(e) => setFilterCategory(e.target.value)} className="rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500">
                <option value="">Toutes catégories</option>{categoryOptions.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
              <input type="date" value={periodFrom} onChange={(e) => setPeriodFrom(e.target.value)} title="Période du" className="rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-emerald-500 focus:outline-none" />
              <input type="date" value={periodTo} onChange={(e) => setPeriodTo(e.target.value)} title="Période au" className="rounded-lg border border-slate-300 px-3 py-2.5 text-sm focus:border-emerald-500 focus:outline-none" />
              {(search || filterVehicle || filterCategory || periodFrom || periodTo) && (
                <ResetFiltersButton onClick={() => { setSearch(''); setFilterVehicle(''); setFilterCategory(''); setPeriodFrom(''); setPeriodTo(''); }} />
              )}
            </div>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-200">
            <thead className="bg-slate-50"><tr>{['Date', 'Véhicule', 'Dépense', 'Fournisseur', 'Paiement', 'Montant', 'Action'].map(h => <th key={h} className="px-4 py-3 text-left text-xs font-semibold uppercase tracking-wider text-slate-500">{h}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-100">
              {filteredExpenses.length === 0 ? <tr><td colSpan={7} className="px-4 py-10 text-center text-sm text-slate-400">Aucune dépense trouvée</td></tr> :
                filteredExpenses.map((expense) => {
                  const vehicle = vehicleById.get(expense.vehicleId);
                  const fromMaintenance = isMaintenanceDerivedExpense(expense.id);
                  return (
                    <tr key={expense.id} className={`hover:bg-slate-50 ${fromMaintenance ? 'bg-amber-50/30' : ''}`}>
                      <td className="px-4 py-3 text-sm text-slate-600">{formatDate(expense.date)}</td>
                      <td className="px-4 py-3">{vehicle ? <Link to={`/vehicule/${vehicle.id}`} className="text-sm font-semibold text-emerald-600 hover:text-emerald-700">{vehicle.numero_immatriculation}</Link> : expense.vehicleId ? <span className="text-sm text-slate-400">Supprimé</span> : expense.vehicule_libre ? <span className="text-sm font-semibold text-slate-700" title="Véhicule saisi manuellement (hors parc)">{expense.vehicule_libre}</span> : <span className="text-sm text-slate-400">Sans véhicule</span>}</td>
                      <td className="px-4 py-3"><p className="text-sm font-semibold text-slate-800">{expense.libelle}</p>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <span className="rounded-full bg-slate-100 px-2 py-0.5">{expense.categorie}</span>
                          {expense.categorie === 'Entretien' && expense.kilometrage_entretien ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-700">{expense.kilometrage_entretien.toLocaleString('fr-FR')} km</span> : null}
                          {fromMaintenance && <span className="inline-flex items-center gap-1 rounded-full bg-blue-100 px-2 py-0.5 text-blue-700"><Wrench className="h-3 w-3" />Depuis Historique Maintenance</span>}
                          {expense.justificatif_nom && <span className="inline-flex items-center gap-1"><Paperclip className="h-3 w-3" />{expense.justificatif_nom}</span>}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-sm text-slate-600">{expense.fournisseur || '-'}</td>
                      <td className="px-4 py-3 text-sm text-slate-600">{expense.mode_paiement || '-'}</td>
                      <td className={`px-4 py-3 text-right text-sm font-bold ${expense.montant < 0 ? 'text-red-600' : 'text-slate-800'}`}>{formatMoney(expense.montant)}</td>
                      <td className="px-4 py-3 text-center print:hidden"><div className="flex items-center justify-center gap-1">
                        {fromMaintenance ? (
                          vehicle ? (
                            <Link to={`/vehicule/${vehicle.id}`} title="Modifiable depuis la fiche véhicule, section Historique Maintenance" className="rounded-lg p-1.5 text-slate-400 hover:bg-blue-50 hover:text-blue-600"><Wrench className="h-4 w-4" /></Link>
                          ) : null
                        ) : (
                          <button onClick={() => handleEdit(expense)} className="rounded-lg p-1.5 text-slate-400 hover:bg-blue-50 hover:text-blue-600" title="Modifier"><Pencil className="h-4 w-4" /></button>
                        )}
                        {canDeleteExpenses && !fromMaintenance && (
                          <DeleteGuardButton
                            module="depenses"
                            recordId={expense.id}
                            forceDirect
                            label={`la dépense « ${expense.libelle} » (${formatMoney(expense.montant)})`}
                            onDelete={() => deleteExpenseRecord(expense.id)}
                            size="md"
                            className="rounded-lg p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600"
                          />
                        )}
                      </div></td>
                    </tr>
                  );
                })}
            </tbody>
          </table>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <h3 className="mb-4 flex items-center gap-2 text-lg font-semibold text-slate-800"><TrendingUp className="h-5 w-5 text-emerald-500" />Évolution mensuelle des dépenses</h3>
          {monthlyExpenseEvolution.length > 0 ? (
            <div className="h-80 w-full"><ResponsiveContainer width="100%" height="100%"><LineChart data={monthlyExpenseEvolution} margin={{ top: 20, right: 24, left: 0, bottom: 8 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" /><XAxis dataKey="mois" tick={{ fontSize: 12 }} /><YAxis tick={{ fontSize: 12 }} tickFormatter={(v) => `${Math.round(Number(v) / 1000)}k`} />
              <Tooltip formatter={(v: any) => [formatMoney(Number(v)), 'Dépenses']} /><Legend />
              <Line type="monotone" dataKey="montant" stroke="#10b981" strokeWidth={3} name="Dépenses" dot={{ r: 4 }}>
                <LabelList dataKey="montant" position="top" formatter={(v: any) => `${Math.round(Number(v) / 1000)}k`} style={{ fontSize: 10, fill: '#475569' }} />
              </Line>
            </LineChart></ResponsiveContainer></div>
          ) : <p className="text-sm text-slate-400">Pas assez de données.</p>}
        </div>
      </div>

      {showForm && (
        <ExpenseFormModal
          expense={editingExpense}
          vehicles={vehicles}
          knownSuppliers={knownSuppliers}
          knownLibelles={knownLibelles}
          knownPaiements={knownPaiements}
          knownFreeVehicles={knownFreeVehicles}
          onSave={handleSaveExpense}
          onClose={() => { setShowForm(false); setEditingExpenseId(null); }}
        />
      )}
    </div>
  );
}

function ExpenseFormModal({ expense, vehicles, knownSuppliers, knownLibelles, knownPaiements, knownFreeVehicles, onSave, onClose }: {
  expense?: ExpenseRecord;
  vehicles: { id: string; numero_immatriculation: string; marque: string; type_commercial: string }[];
  knownSuppliers: string[];
  knownLibelles: string[];
  knownPaiements: string[];
  knownFreeVehicles: string[];
  onSave: (data: Omit<ExpenseRecord, 'id'>, id?: string) => void;
  onClose: () => void;
}) {
  const isKnownPayment = (mode: string) => PAYMENT_OPTIONS.includes(mode);
  const draftKey = expense ? `fleetgest_draft_expense_edit_${expense.id}` : 'fleetgest_draft_expense_new';
  const [f, setF] = usePersistedState(draftKey, {
    vehicleId: expense ? (expense.vehicleId || '__autre__') : '',
    vehicule_libre: expense?.vehicule_libre || '',
    date: expense?.date || new Date().toISOString().slice(0, 10),
    categorie: (expense?.categorie || 'Carburant') as ExpenseCategory,
    libelle: expense?.libelle || '',
    montant: expense ? String(expense.montant) : '',
    fournisseur: expense?.fournisseur || '',
    mode_paiement: expense ? (isKnownPayment(expense.mode_paiement) ? expense.mode_paiement : 'Autre') : 'Espèces',
    numero_piece: expense?.numero_piece || '',
    justificatif_nom: expense?.justificatif_nom || '',
    notes: expense?.notes || '',
    date_entretien: expense?.date_entretien || expense?.date || new Date().toISOString().slice(0, 10),
    kilometrage_entretien: expense?.kilometrage_entretien ? String(expense.kilometrage_entretien) : '',
  });
  const [customPaiement, setCustomPaiement] = useState(expense && !isKnownPayment(expense.mode_paiement) ? expense.mode_paiement : '');
  const up = (k: string, v: string) => setF(p => ({ ...p, [k]: v }));

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!f.vehicleId || !f.libelle || !f.montant) return;
    const finalPaiement = f.mode_paiement === 'Autre' ? (customPaiement.trim() || 'Autre') : f.mode_paiement;
    const data = {
      vehicleId: f.vehicleId === '__autre__' ? '' : f.vehicleId, vehicule_libre: f.vehicleId === '__autre__' ? (f.vehicule_libre || '').trim() : '', date: f.date, categorie: f.categorie, libelle: f.libelle, montant: Number(f.montant),
      fournisseur: f.fournisseur, mode_paiement: finalPaiement, numero_piece: f.numero_piece, justificatif_nom: f.justificatif_nom,
      notes: f.notes, date_entretien: f.categorie === 'Entretien' ? f.date_entretien || f.date : '',
      kilometrage_entretien: f.categorie === 'Entretien' ? Number(f.kilometrage_entretien) || 0 : 0,
    };
    try { localStorage.removeItem(draftKey); } catch { /* ignore */ }
    onSave(data, expense?.id);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white shadow-2xl">
        <div className="sticky top-0 z-10 flex items-center justify-between border-b bg-white px-6 py-4">
          <h3 className="text-lg font-bold">{expense ? 'Modifier la dépense' : 'Ajouter une dépense'}</h3>
          <button onClick={onClose} className="p-1.5 text-slate-400 hover:text-slate-700"><X className="h-5 w-5" /></button>
        </div>
        <form onSubmit={handleSubmit} className="grid grid-cols-2 gap-4 p-6">
          <label className="col-span-2 block text-xs font-medium text-slate-600">Véhicule
            <SearchableSelect required value={f.vehicleId} onChange={v => up('vehicleId', v)} placeholder="Sélectionner un véhicule" options={[{ value: '__autre__', label: 'Autre (non lié à un véhicule)' }, ...vehicles.map(v => ({ value: v.id, label: `${v.numero_immatriculation} - ${v.marque} ${v.type_commercial}` }))]} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" />
          </label>
          {f.vehicleId === '__autre__' && (
            <label className="col-span-2 block text-xs font-medium text-slate-600">Véhicule / engin (saisie libre, facultatif)
              <input list="expense-free-vehicles" value={f.vehicule_libre || ''} onChange={(e) => up('vehicule_libre', e.target.value)} placeholder="Ex: 7876 JA 01, Hyster Bondoukou, tricycle…" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" />
              <datalist id="expense-free-vehicles">{knownFreeVehicles.map(s => <option key={s} value={s} />)}</datalist>
            </label>
          )}
          <label className="block text-xs font-medium text-slate-600">Date<input type="date" required value={f.date} onChange={(e) => setF(p => ({ ...p, date: e.target.value, date_entretien: p.categorie === 'Entretien' ? e.target.value : p.date_entretien }))} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" /></label>
          <label className="block text-xs font-medium text-slate-600">Catégorie
            <select value={f.categorie} onChange={(e) => setF(p => ({ ...p, categorie: e.target.value as ExpenseCategory, date_entretien: e.target.value === 'Entretien' ? p.date : p.date_entretien }))} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500">
              {categoryOptions.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </label>
          {f.categorie === 'Entretien' && (
            <div className="col-span-2 grid grid-cols-2 gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
              <label className="block text-xs font-medium text-slate-600">Date de l'entretien<input type="date" required value={f.date_entretien} onChange={(e) => up('date_entretien', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500" /></label>
              <label className="block text-xs font-medium text-slate-600">Kilométrage<input type="number" min="0" required placeholder="85000" value={f.kilometrage_entretien} onChange={(e) => up('kilometrage_entretien', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-amber-500 focus:outline-none focus:ring-1 focus:ring-amber-500" /></label>
            </div>
          )}
          <label className="col-span-2 block text-xs font-medium text-slate-600">Libellé<SuggestInput suggestions={knownLibelles} required value={f.libelle} onChange={(e) => up('libelle', e.target.value)} placeholder="Ex: Vidange, carburant..." className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" /></label>
          <label className="block text-xs font-medium text-slate-600">
            Montant (FCFA)
            <input type="number" required value={f.montant} onChange={(e) => up('montant', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" />
            <span className="mt-1 block text-[10px] leading-snug text-slate-400">Un montant négatif (ex : -15000) enregistre un avoir ou une correction : il vient diminuer automatiquement tous les totaux concernés.</span>
          </label>
          <label className="block text-xs font-medium text-slate-600">Fournisseur
            <input list="expense-suppliers" value={f.fournisseur} onChange={(e) => up('fournisseur', e.target.value)} placeholder="Ex: Station TotalEnergies" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" />
            <datalist id="expense-suppliers">{knownSuppliers.map(s => <option key={s} value={s} />)}</datalist>
          </label>
          <label className="block text-xs font-medium text-slate-600">Paiement
            <select value={f.mode_paiement} onChange={(e) => up('mode_paiement', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500">
              {PAYMENT_OPTIONS.map(m => <option key={m} value={m}>{m}</option>)}
              <option value="Autre">Autre (préciser)…</option>
            </select>
          </label>
          {f.mode_paiement === 'Autre' && (
            <label className="block text-xs font-medium text-slate-600">Préciser le mode de paiement
              <SuggestInput suggestions={knownPaiements} required value={customPaiement} onChange={(e) => setCustomPaiement(e.target.value)} placeholder="Ex: Chèque différé, Traite…" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" />
            </label>
          )}
          <label className="block text-xs font-medium text-slate-600">N° pièce<input value={f.numero_piece} onChange={(e) => up('numero_piece', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" /></label>
          <label className="block text-xs font-medium text-slate-600">Justificatif<input type="file" accept=".pdf,.jpg,.jpeg,.png" onChange={(e) => up('justificatif_nom', e.target.files?.[0]?.name ?? '')} className="mt-1 w-full text-xs text-slate-500 file:mr-2 file:rounded-md file:border-0 file:bg-slate-100 file:px-2 file:py-1.5 file:text-xs file:font-medium file:text-slate-600" /></label>
          <label className="col-span-2 block text-xs font-medium text-slate-600">Notes<textarea rows={2} value={f.notes} onChange={(e) => up('notes', e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none focus:ring-1 focus:ring-emerald-500" /></label>
          <div className="col-span-2 flex justify-end gap-3 border-t pt-4">
            <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 px-5 py-2 text-sm text-slate-600 hover:bg-slate-50">Annuler</button>
            <button type="submit" className="rounded-lg bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-700">{expense ? 'Mettre à jour' : 'Enregistrer la dépense'}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
