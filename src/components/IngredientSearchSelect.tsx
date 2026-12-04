import React, { useState, useRef, useEffect, useMemo } from 'react';
import { Search, X, Plus, Wheat, Flame, Sparkles } from 'lucide-react';
import { KURSK_MALT_PRODUCTS, isKurskMalt } from '../utils/brewingSubstitutions';
import { COMMON_GRAINS, COMMON_HOPS, COMMON_YEASTS } from '../data/defaultData';
import { Yeast } from '../types/brewing';
import { ebcToHex } from '../utils/brewingMath';

export interface GrainOption {
  name: string;
  potentialSg: number;
  colorEbc: number;
  type: 'base' | 'caramel' | 'roasted' | 'wheat' | 'adjunct' | 'acid';
  group?: string;
  isKursk?: boolean;
}

export interface HopOption {
  name: string;
  alphaAcid: number;
  profile?: string;
  region?: string;
}

interface Props {
  type: 'grain' | 'hop' | 'yeast';
  onSelectGrain?: (grain: GrainOption) => void;
  onSelectHop?: (hop: HopOption) => void;
  onSelectYeast?: (yeast: Yeast) => void;
  onCustomAdd: (customName?: string) => void;
  className?: string;
  placeholder?: string;
  /** 'input' — классическая строка поиска; 'button' — кнопка с «+», открывающая список выбора */
  triggerMode?: 'input' | 'button';
  triggerLabel?: string;
  triggerVariant?: 'primary' | 'dashed';
  dropdownAlign?: 'left' | 'right';
}

// Карта соответствия первых букв и слогов RU <-> EN для мгновенного поиска хмеля и солода
const RU_TO_EN_LETTER_MAP: Record<string, string[]> = {
  'а': ['a'],
  'б': ['b'],
  'в': ['v', 'w'],
  'г': ['g'],
  'д': ['d'],
  'е': ['e'],
  'ё': ['yo', 'e'],
  'ж': ['zh', 'j'],
  'з': ['z'],
  'и': ['i'],
  'й': ['y', 'j'],
  'к': ['k', 'c'],
  'л': ['l'],
  'м': ['m'],
  'н': ['n'],
  'о': ['o'],
  'п': ['p'],
  'р': ['r'],
  'с': ['s', 'c'],
  'т': ['t'],
  'у': ['u'],
  'ф': ['f', 'ph'],
  'х': ['h', 'kh'],
  'ц': ['ts', 'c'],
  'ч': ['ch'],
  'ш': ['sh'],
  'щ': ['shch'],
  'э': ['e'],
  'ю': ['yu', 'u'],
  'я': ['ya', 'ja'],
};

const EN_TO_RU_LETTER_MAP: Record<string, string[]> = {
  'a': ['а'],
  'b': ['б'],
  'c': ['к', 'с', 'ц'],
  'd': ['д'],
  'e': ['е', 'э'],
  'f': ['ф'],
  'g': ['г'],
  'h': ['х'],
  'i': ['и'],
  'j': ['дж', 'ж', 'й'],
  'k': ['к'],
  'l': ['л'],
  'm': ['м'],
  'n': ['н'],
  'o': ['о'],
  'p': ['п'],
  'q': ['к'],
  'r': ['р'],
  's': ['с', 'ш'],
  't': ['т'],
  'u': ['у', 'ю'],
  'v': ['в'],
  'w': ['в'],
  'x': ['кс', 'х'],
  'y': ['й', 'ы', 'я'],
  'z': ['з'],
};

/**
 * Получение вариантов транслитерации для первых букв / слогов
 */
function getTransliterationPrefixes(query: string): string[] {
  if (!query) return [];
  const q = query.toLowerCase().trim();
  const list = new Set<string>();

  const first = q[0];
  if (RU_TO_EN_LETTER_MAP[first]) {
    RU_TO_EN_LETTER_MAP[first].forEach(l => list.add(l));
  }
  if (EN_TO_RU_LETTER_MAP[first]) {
    EN_TO_RU_LETTER_MAP[first].forEach(l => list.add(l));
  }

  // Частые пивоваренные префиксы
  if (q.startsWith('наг')) {
    list.add('nug');
    list.add('nag');
  }
  if (q.startsWith('nug') || q.startsWith('nag')) {
    list.add('наг');
  }
  if (q.startsWith('цит')) list.add('cit');
  if (q.startsWith('cit')) list.add('цит');
  if (q.startsWith('кас')) list.add('cas');
  if (q.startsWith('cas')) list.add('кас');
  if (q.startsWith('моз')) list.add('mos');
  if (q.startsWith('mos')) list.add('моз');
  if (q.startsWith('сим')) list.add('sim');
  if (q.startsWith('sim')) list.add('сим');
  if (q.startsWith('маг')) list.add('mag');
  if (q.startsWith('mag')) list.add('маг');
  if (q.startsWith('пер')) list.add('per');
  if (q.startsWith('per')) list.add('пер');
  if (q.startsWith('ноз')) list.add('nor');
  if (q.startsWith('nor')) list.add('ноз');
  if (q.startsWith('жат')) list.add('saa');
  if (q.startsWith('saa')) list.add('жат');

  return Array.from(list);
}

/**
 * Проверка совпадения по началу названия или началу любого слова.
 * Для 1-2 букв строго проверяем только начало слов (чтобы при вводе 'Н' не вылезали все хмели с буквой 'н' внутри слова).
 */
function matchesPrefix(target: string, query: string): boolean {
  if (!query) return true;
  const cleanTarget = target.toLowerCase().trim();
  const cleanQuery = query.toLowerCase().trim();

  // 1. Прямое совпадение начала названия
  if (cleanTarget.startsWith(cleanQuery)) return true;

  // 2. Начало любого из слов (разделители: пробелы, скобки, тире, слэши)
  const words = cleanTarget.split(/[\s\(\)\/\-\,\.]+/).filter(Boolean);
  if (words.some(w => w.startsWith(cleanQuery))) return true;

  // 3. Фонетическое / транслитерационное совпадение первой буквы или префикса
  const prefixes = getTransliterationPrefixes(cleanQuery);
  for (const p of prefixes) {
    if (cleanTarget.startsWith(p)) return true;
    if (words.some(w => w.startsWith(p))) return true;
  }

  // 4. При вводе от 3 символов разрешаем вхождение подстроки (как запасной вариант)
  if (cleanQuery.length >= 3 && cleanTarget.includes(cleanQuery)) {
    return true;
  }

  return false;
}

/**
 * Приоритет ранжирования:
 * 0 - Название начинается в точности с запроса (например "Наггет" при вводе "Н" или "На")
 * 1 - Одно из слов в названии начинается с запроса (например "Nugget (Наггет)" при вводе "Н")
 * 2 - Название начинается с транслитерированной буквы/префикса (например "Nugget" при вводе "Н")
 * 3 - Одно из слов начинается с транслитерированной буквы/префикса
 * 10 - Подстрока внутри названия (для длинных запросов)
 */
function getMatchScore(target: string, query: string): number {
  if (!query) return 100;
  const cleanTarget = target.toLowerCase().trim();
  const cleanQuery = query.toLowerCase().trim();

  if (cleanTarget.startsWith(cleanQuery)) return 0;

  const words = cleanTarget.split(/[\s\(\)\/\-\,\.]+/).filter(Boolean);
  if (words.some(w => w.startsWith(cleanQuery))) return 1;

  const prefixes = getTransliterationPrefixes(cleanQuery);
  for (const p of prefixes) {
    if (cleanTarget.startsWith(p)) return 2;
    if (words.some(w => w.startsWith(p))) return 3;
  }

  if (cleanQuery.length >= 3 && cleanTarget.includes(cleanQuery)) return 10;
  return 999;
}

export const IngredientSearchSelect: React.FC<Props> = ({
  type,
  onSelectGrain,
  onSelectHop,
  onSelectYeast,
  onCustomAdd,
  className = '',
  placeholder,
  triggerMode = 'input',
  triggerLabel,
  triggerVariant = 'primary',
  dropdownAlign = 'left'
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Каталог всех доступных солодов
  const allGrains: GrainOption[] = useMemo(() => {
    const list: GrainOption[] = [];
    // Курский солод - первоочередный приоритет
    KURSK_MALT_PRODUCTS.forEach(g => {
      list.push({
        name: g.name,
        potentialSg: g.potentialSg,
        colorEbc: g.colorEbc,
        type: g.type,
        group: 'Курский солод',
        isKursk: true
      });
    });
    // Импортные солода
    COMMON_GRAINS.forEach(g => {
      if (!list.some(existing => existing.name === g.name)) {
        list.push({
          name: g.name,
          potentialSg: g.potentialSg,
          colorEbc: g.colorEbc,
          type: g.type,
          group: g.group || 'Импортный',
          isKursk: isKurskMalt(g.name)
        });
      }
    });
    return list;
  }, []);

  // Фильтрация солодов по началу ввода букв (без обрезки при просмотре полного списка)
  const filteredGrains = useMemo(() => {
    const q = search.trim();
    if (!q) {
      return allGrains;
    }
    return allGrains
      .filter(g => matchesPrefix(g.name, q) || (g.group && matchesPrefix(g.group, q)))
      .sort((a, b) => {
        const scoreA = getMatchScore(a.name, q);
        const scoreB = getMatchScore(b.name, q);
        if (scoreA !== scoreB) return scoreA - scoreB;
        if (a.isKursk && !b.isKursk) return -1;
        if (!a.isKursk && b.isKursk) return 1;
        return a.name.localeCompare(b.name, 'ru');
      });
  }, [allGrains, search]);

  // Фильтрация хмелей по началу ввода букв (весь каталог доступен в списке)
  const filteredHops = useMemo(() => {
    const q = search.trim();
    if (!q) {
      return COMMON_HOPS;
    }
    return COMMON_HOPS
      .filter(h => matchesPrefix(h.name, q) || (h.region && matchesPrefix(h.region, q)) || (h.profile && h.profile.toLowerCase().includes(q.toLowerCase())))
      .sort((a, b) => {
        const scoreA = getMatchScore(a.name, q);
        const scoreB = getMatchScore(b.name, q);
        if (scoreA !== scoreB) return scoreA - scoreB;
        return a.name.localeCompare(b.name, 'ru');
      });
  }, [search]);

  // Фильтрация дрожжей по началу ввода букв и лабораториям (Fermentis, Mangrove Jack's, Lallemand)
  const filteredYeasts = useMemo(() => {
    const q = search.trim();
    if (!q) {
      return COMMON_YEASTS;
    }
    return COMMON_YEASTS
      .filter(y => matchesPrefix(y.name, q) || matchesPrefix(y.lab, q) || (y.styleDescription && matchesPrefix(y.styleDescription, q)))
      .sort((a, b) => {
        const scoreA = getMatchScore(a.name, q);
        const scoreB = getMatchScore(b.name, q);
        if (scoreA !== scoreB) return scoreA - scoreB;
        return a.name.localeCompare(b.name, 'ru');
      });
  }, [search]);

  // Закрытие при клике снаружи
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Автофокус на поле фильтра при открытии по кнопке «+»
  useEffect(() => {
    if (isOpen && triggerMode === 'button') {
      const id = window.setTimeout(() => inputRef.current?.focus(), 20);
      return () => window.clearTimeout(id);
    }
  }, [isOpen, triggerMode]);

  const handleSelectGrainItem = (grain: GrainOption) => {
    onSelectGrain?.(grain);
    setSearch('');
    setIsOpen(false);
  };

  const handleSelectHopItem = (hop: HopOption) => {
    onSelectHop?.(hop);
    setSearch('');
    setIsOpen(false);
  };

  const handleSelectYeastItem = (yeast: Yeast) => {
    onSelectYeast?.(yeast);
    setSearch('');
    setIsOpen(false);
  };

  const handleCreateCustom = () => {
    onCustomAdd(search.trim() || undefined);
    setSearch('');
    setIsOpen(false);
  };

  const currentCount = type === 'grain' ? filteredGrains.length : type === 'hop' ? filteredHops.length : filteredYeasts.length;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) {
      if (e.key === 'ArrowDown' || e.key === 'Enter') {
        setIsOpen(true);
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex(prev => (prev + 1) % (currentCount + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex(prev => (prev - 1 + currentCount + 1) % (currentCount + 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (highlightedIndex === currentCount || currentCount === 0) {
        handleCreateCustom();
      } else if (type === 'grain' && filteredGrains[highlightedIndex]) {
        handleSelectGrainItem(filteredGrains[highlightedIndex]);
      } else if (type === 'hop' && filteredHops[highlightedIndex]) {
        handleSelectHopItem(filteredHops[highlightedIndex]);
      } else if (type === 'yeast' && filteredYeasts[highlightedIndex]) {
        handleSelectYeastItem(filteredYeasts[highlightedIndex]);
      }
    } else if (e.key === 'Escape') {
      setIsOpen(false);
    }
  };

  const defaultPlaceholder = type === 'grain'
    ? '🔍 Найти солод (введите «К», «Пилснер»...)'
    : type === 'hop'
    ? '🔍 Найти хмель (введите «Н», «Наггет», «Citra»...)'
    : '🔍 Найти дрожжи (введите «US-05», «W-34/70», «M44»...)';

  const defaultButtonLabel = type === 'grain'
    ? 'Добавить солод'
    : type === 'hop'
    ? 'Добавить хмель'
    : 'Выбрать дрожжи';

  const triggerButtonClasses = triggerVariant === 'dashed'
    ? `w-full py-2 border-2 border-dashed rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
        type === 'grain'
          ? 'border-stone-200 dark:border-stone-800 hover:border-amber-400 text-stone-600 dark:text-stone-300 hover:text-amber-700 dark:hover:text-amber-400 hover:bg-amber-50/40 dark:hover:bg-amber-950/20'
          : type === 'hop'
          ? 'border-stone-200 dark:border-stone-800 hover:border-emerald-400 text-stone-600 dark:text-stone-300 hover:text-emerald-700 dark:hover:text-emerald-400 hover:bg-emerald-50/40 dark:hover:bg-emerald-950/20'
          : 'border-stone-200 dark:border-stone-800 hover:border-purple-400 text-stone-600 dark:text-stone-300 hover:text-purple-700'
      }`
    : `px-3 py-1.5 rounded-lg text-xs font-bold flex items-center justify-center gap-1.5 shadow-2xs transition-all cursor-pointer active:scale-95 ${
        type === 'grain'
          ? 'bg-amber-500 hover:bg-amber-600 text-stone-950 border border-amber-600/30'
          : type === 'hop'
          ? 'bg-emerald-600 hover:bg-emerald-700 text-white border border-emerald-700/30'
          : 'bg-purple-600 hover:bg-purple-700 text-white border border-purple-700/30'
      }`;

  return (
    <div ref={containerRef} className={`relative min-w-0 ${className}`}>
      {triggerMode === 'button' ? (
        <button
          type="button"
          onClick={() => {
            setIsOpen(prev => {
              const next = !prev;
              if (next) {
                setSearch('');
                setHighlightedIndex(0);
              }
              return next;
            });
          }}
          aria-expanded={isOpen}
          className={triggerButtonClasses}
        >
          <Plus className="w-4 h-4 stroke-[2.5] shrink-0" />
          <span>{triggerLabel || defaultButtonLabel}</span>
        </button>
      ) : (
        /* Строка поиска с иконкой */
        <div className="relative flex items-center">
          <div className="absolute left-2.5 pointer-events-none text-stone-400 dark:text-stone-500">
            {type === 'grain' ? (
              <Wheat className="w-3.5 h-3.5 text-amber-600 dark:text-amber-500" />
            ) : type === 'hop' ? (
              <Flame className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-500" />
            ) : (
              <span className="text-xs">🧪</span>
            )}
          </div>

          <input
            ref={inputRef}
            type="text"
            value={search}
            onFocus={() => {
              setIsOpen(true);
              setHighlightedIndex(0);
            }}
            onChange={(e) => {
              setSearch(e.target.value);
              setIsOpen(true);
              setHighlightedIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder={placeholder || defaultPlaceholder}
            className={`w-full pl-8 pr-8 py-1.5 rounded-xl text-[11px] sm:text-xs font-semibold bg-white dark:bg-stone-850 hover:bg-stone-50 dark:hover:bg-stone-800 text-stone-900 dark:text-stone-100 border transition-all focus:outline-none focus:ring-2 shadow-2xs ${
              type === 'grain'
                ? 'border-amber-300 dark:border-amber-700/80 focus:ring-amber-500/30 focus:border-amber-500'
                : type === 'hop'
                ? 'border-emerald-300 dark:border-emerald-700/80 focus:ring-emerald-500/30 focus:border-emerald-500'
                : 'border-purple-300 dark:border-purple-700/80 focus:ring-purple-500/30 focus:border-purple-500'
            }`}
          />

          {search ? (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                inputRef.current?.focus();
              }}
              className="absolute right-2 text-stone-400 hover:text-stone-600 dark:hover:text-stone-200 p-0.5 rounded cursor-pointer"
              title="Очистить поиск"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          ) : (
            <div className="absolute right-2 text-stone-400 pointer-events-none">
              <Search className="w-3.5 h-3.5 opacity-60" />
            </div>
          )}
        </div>
      )}

      {/* Выпадающий список результатов (на мобильных — по центру экрана без обрезки, на ПК — под кнопкой) */}
      {isOpen && (
        <>
          {triggerMode === 'button' && (
            <div
              className="fixed inset-0 bg-black/40 backdrop-blur-[1px] z-40 sm:hidden"
              onClick={() => setIsOpen(false)}
              aria-hidden="true"
            />
          )}
          <div
            className={`z-50 rounded-xl bg-white dark:bg-stone-900 border border-stone-200 dark:border-stone-700 shadow-2xl divide-y divide-stone-100 dark:divide-stone-800 animate-in fade-in zoom-in-95 duration-100 ${
              triggerMode === 'button'
                ? `fixed inset-x-3 top-1/2 -translate-y-1/2 sm:translate-y-0 sm:top-auto sm:inset-x-auto sm:absolute sm:mt-1.5 sm:w-[360px] ${
                    dropdownAlign === 'right' ? 'sm:right-0 sm:left-auto' : 'sm:left-0'
                  }`
                : 'absolute mt-1.5 left-0 right-0 min-w-[280px] sm:min-w-[340px]'
            }`}
          >
            {/* Строка фильтра внутри списка при открытии по кнопке «+» */}
            {triggerMode === 'button' && (
              <div className="p-2 bg-stone-50/90 dark:bg-stone-850 rounded-t-xl flex items-center gap-1.5">
                <div className="relative flex-1 flex items-center">
                  <Search className="w-3.5 h-3.5 absolute left-2.5 text-stone-400 pointer-events-none" />
                  <input
                    ref={inputRef}
                    type="text"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setHighlightedIndex(0);
                    }}
                    onKeyDown={handleKeyDown}
                    placeholder={(placeholder || defaultPlaceholder).replace(/^🔍\s*/, '')}
                    className={`w-full pl-8 pr-7 py-1.5 rounded-lg text-xs font-semibold bg-white dark:bg-stone-900 text-stone-900 dark:text-stone-100 border focus:outline-none focus:ring-2 ${
                      type === 'grain'
                        ? 'border-amber-300 dark:border-amber-700/80 focus:ring-amber-500/30 focus:border-amber-500'
                        : type === 'hop'
                        ? 'border-emerald-300 dark:border-emerald-700/80 focus:ring-emerald-500/30 focus:border-emerald-500'
                        : 'border-purple-300 dark:border-purple-700/80 focus:ring-purple-500/30 focus:border-purple-500'
                    }`}
                  />
                  {search && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearch('');
                        inputRef.current?.focus();
                      }}
                      className="absolute right-2 text-stone-400 hover:text-stone-600 dark:hover:text-stone-200 p-0.5 rounded cursor-pointer"
                      title="Очистить поиск"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  className="sm:hidden p-1.5 rounded-lg text-stone-500 hover:bg-stone-200 dark:hover:bg-stone-800 cursor-pointer"
                  aria-label="Закрыть список"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            )}

          {/* Информационная строка активного поиска */}
          {search ? (
            <div className="px-3 py-1.5 bg-stone-50/90 dark:bg-stone-850 text-[10px] text-stone-500 dark:text-stone-400 flex items-center justify-between">
              <span>
                Совпадение по запросу «<b className="text-amber-800 dark:text-amber-300 font-extrabold">{search}</b>»:
              </span>
              <span className="font-mono font-bold bg-stone-200/70 dark:bg-stone-800 px-1.5 py-0.2 rounded text-[9px]">
                {currentCount} {type === 'grain' ? 'солодов' : type === 'hop' ? 'хмелей' : 'штаммов дрожжей'}
              </span>
            </div>
          ) : (
            <div className="px-3 py-1.5 bg-stone-50/90 dark:bg-stone-850 text-[10px] text-stone-500 dark:text-stone-400 flex items-center justify-between">
              <span>
                {type === 'grain' ? '🌾 Выберите солод из списка:' : type === 'hop' ? '🌿 Выберите хмель из списка:' : '🧪 Выберите штамм дрожжей:'}
              </span>
              <span className="font-mono font-bold text-[9px] text-stone-400">всего {currentCount}</span>
            </div>
          )}

          <div className="max-h-72 overflow-y-auto">
          {/* Результаты для СОЛОДА */}
          {type === 'grain' && (
            <div className="py-1">
              {filteredGrains.length === 0 ? (
                <div className="p-3 text-center text-xs text-stone-500">
                  Солод с началом на «{search}» не найден
                </div>
              ) : (
                filteredGrains.map((g, idx) => {
                  const isHighlighted = idx === highlightedIndex;
                  return (
                    <button
                      key={`${g.name}_${idx}`}
                      type="button"
                      onClick={() => handleSelectGrainItem(g)}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors cursor-pointer text-xs ${
                        isHighlighted
                          ? 'bg-amber-500/15 dark:bg-amber-950/60 text-amber-950 dark:text-amber-200'
                          : 'hover:bg-stone-50 dark:hover:bg-stone-850 text-stone-800 dark:text-stone-200'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <span
                          className="w-3.5 h-3.5 rounded-full shrink-0 border border-stone-300 dark:border-stone-600 shadow-2xs"
                          style={{ backgroundColor: ebcToHex(g.colorEbc) }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-[11px] sm:text-xs leading-tight truncate">
                            {g.name}
                          </div>
                          <div className="text-[10px] text-stone-500 dark:text-stone-400 flex items-center gap-1.5 mt-0.5">
                            {g.isKursk ? (
                              <span className="px-1.5 py-0.2 rounded font-bold bg-amber-500/20 text-amber-900 dark:text-amber-300 border border-amber-300/40 text-[9px]">
                                🌾 Курский
                              </span>
                            ) : (
                              <span className="opacity-80 text-[10px]">{g.group}</span>
                            )}
                            <span>•</span>
                            <span className="font-mono font-bold text-[10px]">{g.colorEbc} EBC</span>
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0 flex items-center gap-1 text-[11px] font-bold text-amber-700 dark:text-amber-400">
                        <Plus className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Добавить</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}

          {/* Результаты для ХМЕЛЯ */}
          {type === 'hop' && (
            <div className="py-1">
              {filteredHops.length === 0 ? (
                <div className="p-3 text-center text-xs text-stone-500">
                  Хмель с началом на «{search}» не найден
                </div>
              ) : (
                filteredHops.map((h, idx) => {
                  const isHighlighted = idx === highlightedIndex;
                  return (
                    <button
                      key={`${h.name}_${idx}`}
                      type="button"
                      onClick={() => handleSelectHopItem(h)}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors cursor-pointer text-xs ${
                        isHighlighted
                          ? 'bg-emerald-500/15 dark:bg-emerald-950/60 text-emerald-950 dark:text-emerald-200'
                          : 'hover:bg-stone-50 dark:hover:bg-stone-850 text-stone-800 dark:text-stone-200'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <span className="text-emerald-600 dark:text-emerald-400 font-bold text-xs shrink-0">
                          🌿
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-[11px] sm:text-xs leading-tight truncate">
                            {h.name}
                          </div>
                          <div className="text-[10px] text-stone-500 dark:text-stone-400 flex items-center gap-1.5 mt-0.5 truncate">
                            <span className="px-1.5 py-0.2 rounded font-mono font-bold bg-emerald-500/15 text-emerald-900 dark:text-emerald-300 text-[9px]">
                              α {h.alphaAcid}%
                            </span>
                            {h.region && (
                              <span className="font-semibold text-stone-600 dark:text-stone-300 text-[10px]">{h.region}</span>
                            )}
                            {h.profile && (
                              <>
                                <span>•</span>
                                <span className="truncate opacity-75 text-[10px]">{h.profile}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0 flex items-center gap-1 text-[11px] font-bold text-emerald-700 dark:text-emerald-400">
                        <Plus className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Добавить</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}

          {/* Результаты для ДРОЖЖЕЙ */}
          {type === 'yeast' && (
            <div className="py-1">
              {filteredYeasts.length === 0 ? (
                <div className="p-3 text-center text-xs text-stone-500">
                  Штамм дрожжей с началом на «{search}» не найден
                </div>
              ) : (
                filteredYeasts.map((y, idx) => {
                  const isHighlighted = idx === highlightedIndex;
                  return (
                    <button
                      key={`${y.name}_${idx}`}
                      type="button"
                      onClick={() => handleSelectYeastItem(y)}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition-colors cursor-pointer text-xs ${
                        isHighlighted
                          ? 'bg-purple-500/15 dark:bg-purple-950/60 text-purple-950 dark:text-purple-200'
                          : 'hover:bg-stone-50 dark:hover:bg-stone-850 text-stone-800 dark:text-stone-200'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <span className="text-purple-600 dark:text-purple-400 font-bold text-xs shrink-0">
                          🧪
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-[11px] sm:text-xs leading-tight truncate">
                            {y.name}
                          </div>
                          <div className="text-[10px] text-stone-500 dark:text-stone-400 flex items-center gap-1.5 mt-0.5 truncate">
                            <span className="px-1.5 py-0.2 rounded font-bold bg-purple-500/15 text-purple-900 dark:text-purple-300 text-[9px]">
                              {y.lab}
                            </span>
                            <span className="font-mono text-stone-600 dark:text-stone-300 text-[10px]">
                              {y.attenuationPercent}% сбраж.
                            </span>
                            <span>•</span>
                            <span className="font-mono text-stone-600 dark:text-stone-300 text-[10px]">
                              {y.tempRange[0]}-{y.tempRange[1]}°C
                            </span>
                            {y.styleDescription && (
                              <>
                                <span>•</span>
                                <span className="truncate opacity-75 text-[10px]">{y.styleDescription}</span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0 flex items-center gap-1 text-[11px] font-bold text-purple-700 dark:text-purple-400">
                        <Plus className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Выбрать</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}

          </div>

          {/* Опция создания своего солода, хмеля или дрожжей */}
          <div className="p-1.5 bg-stone-50 dark:bg-stone-850 rounded-b-xl">
            <button
              type="button"
              onClick={handleCreateCustom}
              className="w-full py-2 px-3 rounded-lg border border-dashed border-stone-300 dark:border-stone-700 hover:border-amber-400 dark:hover:border-amber-600 hover:bg-white dark:hover:bg-stone-800 text-left flex items-center justify-between text-xs font-bold text-stone-700 dark:text-stone-300 transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2 truncate">
                <Sparkles className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                <span className="truncate">
                  {search.trim()
                    ? `✍️ Создать «${search.trim()}» (свои ${type === 'grain' ? 'солод' : type === 'hop' ? 'хмель' : 'дрожжи'})`
                    : `✍️ + Создать свой ${type === 'grain' ? 'солод' : type === 'hop' ? 'хмель' : 'штамм дрожжей'} с нуля`}
                </span>
              </div>
              <span className="text-[10px] text-amber-700 dark:text-amber-400 font-normal shrink-0 ml-1">
                свои параметры
              </span>
            </button>
          </div>
        </div>
        </>
      )}
    </div>
  );
};
