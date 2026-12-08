import { escapeAttr } from '../../utils/Sanitize.js';
import { voiceIcon } from './VoiceVisuals.js';

export function VoiceNameEntry(employee, enabled) {
    if (!enabled) return '';
    return `<section class="employee-voice-name"><button type="button" data-voice-name-employee="${escapeAttr(employee?.id || '')}" ${employee ? '' : 'disabled'}>${voiceIcon('mic')} Enseñar nombre por voz</button>${employee ? '<span>Variantes locales de cómo lo llamamos</span>' : '<span>Guarda el empleado para enseñarle el nombre.</span>'}</section>`;
}
