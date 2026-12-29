import Papa from 'papaparse';
import * as XLSX from 'xlsx';

/**
 * Lit une valeur de ligne importée en essayant plusieurs noms de colonnes possibles
 * (l'utilisateur peut renommer les en-têtes de son fichier), insensible à la casse/aux
 * espaces.
 */
export function getCell(row: Record<string, unknown>, keys: string[]): string {
  const normalized = Object.entries(row).reduce<Record<string, unknown>>((acc, [k, v]) => {
    acc[k.trim().toLowerCase()] = v;
    return acc;
  }, {});
  for (const key of keys) {
    const v = normalized[key.trim().toLowerCase()];
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
  }
  return '';
}

/** Parse un nombre depuis une cellule (accepte virgule décimale, espaces, symboles monétaires). */
export function parseAmount(value: string): number {
  const cleaned = value.replace(/\s/g, '').replace(',', '.').replace(/[A-Za-z]/g, '');
  return Number(cleaned) || 0;
}

/** Forme normalisée d'une immatriculation (sans espaces/tirets, majuscules) pour comparer « AA-193-PS » et « AA 193 PS ». */
export function normalizePlate(plate: string): string {
  return (plate || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Retrouve un véhicule par son immatriculation, en tolérant espaces, tirets et casse. */
export function findVehicleByPlate<V extends { numero_immatriculation: string }>(vehicles: V[], plate: string): V | undefined {
  const exact = vehicles.find((v) => v.numero_immatriculation.toLowerCase() === plate.toLowerCase());
  if (exact) return exact;
  const n = normalizePlate(plate);
  return n ? vehicles.find((v) => normalizePlate(v.numero_immatriculation) === n) : undefined;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
/** Cellule date Excel (objet Date) → « AAAA-MM-JJ » ; les autres valeurs sont laissées telles quelles. */
function dateCellToIso(v: unknown): unknown {
  if (v instanceof Date && !isNaN(v.getTime())) {
    // SheetJS renvoie la date à quelques secondes/minutes près : on arrondit au jour le plus proche.
    const d = new Date(v.getTime() + 12 * 3600 * 1000);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }
  return v;
}

/** Lit un fichier CSV, XLS ou XLSX et retourne ses lignes sous forme d'objets {colonne: valeur}. */
export async function readTabularFile(file: File): Promise<Record<string, unknown>[]> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.csv')) {
    return Papa.parse(await file.text(), { header: true, skipEmptyLines: true }).data as Record<string, unknown>[];
  }
  if (name.endsWith('.xls') || name.endsWith('.xlsx')) {
    // cellDates : les vraies cellules « date » d'Excel arrivent en dates (et non en numéros de série 46023…).
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]]) as Record<string, unknown>[];
    return rows.map((row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, dateCellToIso(v)])));
  }
  throw new Error('Format non supporté. Utilisez un fichier CSV, XLS ou XLSX.');
}

/** Génère et télécharge un fichier Excel (.xlsx) à partir d'un tableau d'objets. */
export function exportRowsToExcel(rows: Record<string, unknown>[], filename: string, sheetName: string) {
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  XLSX.writeFile(wb, filename);
}
