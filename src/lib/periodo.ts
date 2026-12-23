// Períodos de las pantallas de actividad (Ventas y producción, Insumos usados):
// "este mes", "mes anterior", un mes puntual (AAAA-MM) o un día (AAAA-MM-DD).

export const MESES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

export type PeriodoId = 'mes-actual' | 'mes-anterior' | 'ult-30' | 'anio' | 'todo' | string;

/** Un período de un solo día, elegido en el mini calendario: AAAA-MM-DD */
export const esDia = (periodo: PeriodoId) => /^\d{4}-\d{2}-\d{2}$/.test(periodo);

export function limites(periodo: PeriodoId): { desde: number; hasta: number } | null {
  const hoy = new Date();
  const a = hoy.getFullYear();
  const m = hoy.getMonth();
  if (periodo === 'todo') return null;
  if (periodo === 'mes-actual')
    return { desde: new Date(a, m, 1).getTime(), hasta: new Date(a, m + 1, 1).getTime() - 1 };
  if (periodo === 'mes-anterior')
    return { desde: new Date(a, m - 1, 1).getTime(), hasta: new Date(a, m, 1).getTime() - 1 };
  if (periodo === 'ult-30') return { desde: Date.now() - 30 * 864e5, hasta: Date.now() };
  if (periodo === 'anio')
    return { desde: new Date(a, 0, 1).getTime(), hasta: new Date(a + 1, 0, 1).getTime() - 1 };
  if (/^\d{4}-\d{2}$/.test(periodo)) {
    const [aa, mm] = periodo.split('-').map(Number);
    return { desde: new Date(aa, mm - 1, 1).getTime(), hasta: new Date(aa, mm, 1).getTime() - 1 };
  }
  if (esDia(periodo)) {
    const [aa, mm, dd] = periodo.split('-').map(Number);
    return {
      desde: new Date(aa, mm - 1, dd).getTime(),
      hasta: new Date(aa, mm - 1, dd + 1).getTime() - 1,
    };
  }
  return null;
}

export function etiquetaMes(ym: string) {
  const [a, m] = ym.split('-');
  return `${MESES[Number(m) - 1]} ${a}`;
}

export function etiquetaPeriodo(periodo: PeriodoId) {
  if (periodo === 'todo') return 'Histórico completo';
  if (periodo === 'mes-actual') return 'Mes en curso';
  if (periodo === 'mes-anterior') return 'Mes anterior';
  if (periodo === 'ult-30') return 'Últimos 30 días';
  if (periodo === 'anio') return 'Año en curso';
  if (/^\d{4}-\d{2}$/.test(periodo)) return etiquetaMes(periodo);
  if (esDia(periodo)) {
    const [aa, mm, dd] = periodo.split('-').map(Number);
    return `${dd} de ${MESES[mm - 1].toLowerCase()} de ${aa}`;
  }
  return '';
}
