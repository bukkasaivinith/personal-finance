import { Search } from 'lucide-react';
import { DatePicker } from '@/components/date-picker';
import { Select } from '@/components/select';
import { formatDate } from '@/lib/finance';
import { analyticsFilterOptions, type AnalyticsFilters } from '@/lib/transaction-analysis';

import { analyticsPeriods, type AnalyticsRange } from '@/lib/finance-analysis-period';

type PeriodControlsProps = {
  range: AnalyticsRange; onRange: (value: AnalyticsRange) => void;
  offset: number; onOffset: (value: number) => void; from: string; to: string;
  customFrom: string; customTo: string; onFrom: (value: string) => void; onTo: (value: string) => void;
  search: string; onSearch: (value: string) => void; periodLabel?: string; searchLabel?: string;
};

export function FinancePeriodControls({ range, onRange, offset, onOffset, from, to,
  customFrom, customTo, onFrom, onTo, search, onSearch, periodLabel = 'Analysis period', searchLabel = 'Search transactions' }: PeriodControlsProps) {
  return <>
    <div className="analytics-tabs" aria-label={periodLabel}>
      {(Object.keys(analyticsPeriods) as AnalyticsRange[]).map((option) => <button key={option} type="button"
        className={range === option ? 'active' : ''} aria-pressed={range === option} onClick={() => onRange(option)}>{analyticsPeriods[option]}</button>)}
    </div>
    {range !== 'all' && range !== 'custom' ? <div className="finance-period-actions">
      <button type="button" className="secondary-button" onClick={() => onOffset(offset - 1)}>Previous</button>
      <button type="button" className="secondary-button" disabled={offset >= 0} onClick={() => onOffset(offset + 1)}>Next</button>
    </div> : null}
    {range === 'custom' ? <div className="analytics-date-range">
      <DatePicker label="From" value={customFrom} max={customTo || undefined} onChange={onFrom} clearable />
      <DatePicker label="To" value={customTo} min={customFrom || undefined} onChange={onTo} clearable />
    </div> : null}
    {from && to ? <p>{formatDate(from)} – {formatDate(to)}</p> : null}
    <label className="search-field finance-analytics-search"><Search size={16} aria-hidden="true" />
      <input type="search" aria-label={searchLabel} placeholder={searchLabel} value={search} onChange={(event) => onSearch(event.target.value)} />
    </label>
  </>;
}

export function FinanceAnalysisControls({ range, onRange, offset, onOffset, from, to,
  customFrom, customTo, onFrom, onTo, search, onSearch, filters, onFilters, options, compare, onCompare }: {
  range: AnalyticsRange; onRange: (value: AnalyticsRange) => void;
  offset: number; onOffset: (value: number) => void; from: string; to: string;
  customFrom: string; customTo: string; onFrom: (value: string) => void; onTo: (value: string) => void;
  search: string; onSearch: (value: string) => void;
  filters: AnalyticsFilters; onFilters: (value: AnalyticsFilters) => void;
  options: ReturnType<typeof analyticsFilterOptions>; compare: boolean; onCompare: (value: boolean) => void;
}) {
  return <>
    <FinancePeriodControls range={range} onRange={onRange} offset={offset} onOffset={onOffset} from={from} to={to}
      customFrom={customFrom} customTo={customTo} onFrom={onFrom} onTo={onTo} search={search} onSearch={onSearch} />
    <div className="form-grid finance-analytics-filters">
      {([['account', 'Account', options.account], ['category', 'Category', options.category]] as const).map(([key, label, values]) =>
        <label key={key}>{label}<Select aria-label={label} value={filters[key]} onChange={(event) => onFilters({ ...filters, [key]: event.target.value })}>
          <option value="">All</option>{values.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </Select></label>)}
      {([['kind', 'Type'], ['source', 'Source']] as const).map(([key, label]) => <label key={key}>{label}
        <Select aria-label={label} value={filters[key]} onChange={(event) => onFilters({ ...filters, [key]: event.target.value as AnalyticsFilters[typeof key] })}>
          <option value="all">All</option>{options[key].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </Select></label>)}
    </div>
    {range !== 'all' ? <label className="recognition-check"><input type="checkbox" checked={compare} onChange={(event) => onCompare(event.target.checked)} /> Compare with the previous period of equal length</label> : null}
  </>;
}
