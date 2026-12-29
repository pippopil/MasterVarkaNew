/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type BreweryModelId =
  | 'uniholic'
  | 'bavaria'
  | 'easybrew'
  | 'brewzilla_rapt'
  | 'grainfather'
  | 'guten_ardbir'
  | 'craftbeerpi'
  | 'custom_esp';

export type BreweryConnectionMode = 'ap' | 'sta' | 'hbpro_cloud' | 'simulator';

export interface BreweryModelSpec {
  id: BreweryModelId;
  name: string;
  shortName: string;
  manufacturer: string;
  country: string;
  marketShareRu: string;
  description: string;
  defaultIp: string;
  defaultPort: number;
  defaultSsid: string;
  defaultPassword?: string;
  defaultHeaterWatt: number;
  defaultBoilPowerPercent: number;
  protocols: ('http_rest' | 'websocket' | 'rapt_cloud' | 'cbpi_api' | 'tuya_local')[];
  endpoints: {
    status: string;
    control?: string;
    recipe?: string;
  };
  phoneConnectionGuide: {
    apSsid: string;
    apPassword?: string;
    defaultIp: string;
    androidTips: string[];
    iosTips: string[];
    steps: {
      stepNumber: number;
      title: string;
      desc: string;
      important?: boolean;
    }[];
  };
}

export type EasyBrewVariant = 'connect_wifi' | 'standalone_5btn';

export interface EasyBrewDpMap {
  power: string;         // Вкл/выкл котла (boolean)
  mode: string;          // Ручной/авто режим (enum/string/number)
  targetTemp: string;    // Целевая температура (°C, с учётом tempScale)
  currentTemp: string;   // Текущая температура (°C, с учётом tempScale)
  heaterPower: string;   // Мощность ТЭНа (Вт или %)
  pump: string;          // Насос циркуляции (boolean)
  timer: string;         // Таймер паузы/кипа (мин)
  status: string;        // Статус/ошибка (enum/string)
  tempScale: 1 | 10;     // Множитель температуры (1 = 65 -> 65°C, 10 = 650 -> 65.0°C)
  powerUnit: 'watt' | 'percent'; // Единицы измерения мощности в DP
}

export interface EasyBrewConnectionConfig {
  variant: EasyBrewVariant;
  deviceId?: string;
  localKey?: string;
  protocolVersion: '3.3' | '3.4' | '3.5';
  dpMap: EasyBrewDpMap;
}

export interface UserBrewery {
  id: string;
  name: string;
  modelId: BreweryModelId;
  connectionMode: BreweryConnectionMode;
  ip: string;
  port: number;
  webUrl?: string;
  deviceMac?: string;
  ssid?: string;
  password?: string;
  heaterPowerWatt: number;
  boilPowerPercent: number;
  pumpWorkMinutes: number;
  pumpRestMinutes: number;
  tempSensorOffsetC: number;
  isDefault?: boolean;
  notes?: string;
  easyBrewConfig?: EasyBrewConnectionConfig;
  createdAt: string;
  updatedAt: string;
}
