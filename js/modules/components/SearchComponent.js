import icons from '../ui/IconSystem.js';
import { ComponentBase } from './ComponentBase.js';
import { debounce } from '../utils/Performance.js';
import { escapeAttr } from '../utils/Sanitize.js';

export class SearchComponent extends ComponentBase {
    // REQ-R2D-01: conectar la búsqueda al montar el componente.
    createElement(html = this.render()) {
        const element = super.createElement(html);
        const { onSearch, debounceTime = 300 } = this.props;
        if (typeof onSearch === 'function') {
            const search = debounce(onSearch, debounceTime);
            element.querySelector('.search-input')?.addEventListener('input', event => search(event.target.value));
        }
        return element;
    }

    render() {
        const { placeholder } = this.props;
        return `
                    <div class="search-component">
                        <span class="search-icon">${icons.get('search')}</span>
                        <input 
                            type="text" 
                            class="search-input" 
                            placeholder="${escapeAttr(placeholder || 'Buscar...')}">
                    </div>
                `;
    }
}
