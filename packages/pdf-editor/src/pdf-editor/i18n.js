import { createI18n } from '../../../web-kit/src/i18n.js';
import de from './i18n/de.js';

export const { t, fmt, locale, setLocale, subscribe } = createI18n(de);
