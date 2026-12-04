import React, { useState, useEffect, useRef } from 'react';

export interface SafeNumberInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> {
  value: number;
  onChange: (val: number) => void;
  min?: number;
  max?: number;
  step?: number | string;
  fallbackValue?: number;
  allowDecimals?: boolean;
  clearZeroOnFocus?: boolean;
  selectOnFocus?: boolean;
}

/**
 * Надежный числовой инпут, не сбрасывающий значение при стирании цифр
 * (решает проблему зависания "1" или "20" при попытке стереть или ввести число с нуля).
 */
export const SafeNumberInput: React.FC<SafeNumberInputProps> = ({
  value,
  onChange,
  min = 1,
  max = 1000,
  fallbackValue = 20,
  allowDecimals = true,
  clearZeroOnFocus = true,
  selectOnFocus = true,
  className,
  onBlur,
  onFocus,
  placeholder,
  ...rest
}) => {
  const [text, setText] = useState<string>(String(value ?? fallbackValue));
  const isFocusedRef = useRef(false);

  useEffect(() => {
    if (isFocusedRef.current) return;
    const currentNum = parseFloat(text);
    if (!isNaN(value) && (isNaN(currentNum) || Math.abs(currentNum - value) > 0.0001)) {
      setText(String(value));
    }
  }, [value, text]);

  const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    isFocusedRef.current = true;
    const num = parseFloat(text);
    if (clearZeroOnFocus && !isNaN(num) && num === 0) {
      setText('');
    } else if (selectOnFocus) {
      e.currentTarget.select();
    }
    if (onFocus) {
      onFocus(e);
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    let raw = e.target.value.replace(',', '.');
    // Разрешаем ввод пустой строки, цифр и одной десятичной точки
    if (raw === '' || (allowDecimals ? /^[0-9]*\.?[0-9]*$/ : /^[0-9]*$/).test(raw)) {
      // Убираем ведущий ноль при вводе целого числа (напр. "05" -> "5"), сохраняя "0." и "0"
      if (raw.length > 1 && raw.startsWith('0') && !raw.startsWith('0.')) {
        raw = raw.replace(/^0+/, '') || '0';
      }
      setText(raw);
      if (raw === '') {
        if (min <= 0) {
          onChange(0);
        }
      } else if (raw !== '.') {
        const parsed = parseFloat(raw);
        if (!isNaN(parsed) && parsed >= min && parsed <= max) {
          onChange(parsed);
        }
      }
    }
  };

  const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
    isFocusedRef.current = false;
    const parsed = parseFloat(text);
    let finalVal: number;
    if (isNaN(parsed) || parsed < min) {
      finalVal = fallbackValue;
    } else if (parsed > max) {
      finalVal = max;
    } else {
      finalVal = allowDecimals ? Math.round(parsed * 100) / 100 : Math.round(parsed);
    }
    setText(String(finalVal));
    onChange(finalVal);
    if (onBlur) {
      onBlur(e);
    }
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      value={text}
      placeholder={placeholder ?? (min <= 0 ? '0' : undefined)}
      onFocus={handleFocus}
      onChange={handleChange}
      onBlur={handleBlur}
      className={className}
      {...rest}
    />
  );
};
