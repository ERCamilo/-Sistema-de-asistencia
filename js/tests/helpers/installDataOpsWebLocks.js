// jsdom has no Web Locks API. Model the exclusive non-waiting lock used by
// DataOps so existing replacement tests exercise the real application path.
if (typeof navigator !== 'undefined' && !navigator.locks) {
    const held = new Set();
    Object.defineProperty(navigator, 'locks', { configurable: true, value: {
        async request(name, options, callback) {
            if (held.has(name)) {
                if (options.ifAvailable) return callback(null);
                throw new Error('Test Web Locks mock only supports ifAvailable requests');
            }
            held.add(name);
            try { return await callback({ name, mode: 'exclusive' }); }
            finally { held.delete(name); }
        }
    } });
}

import { claimLocalOwnership } from '../../modules/services/LocalDataOwner.js';
import {adoptCloudOperationEpoch} from '../../modules/services/CloudOperationRecovery.js';
beforeEach(()=>{localStorage.clear();adoptCloudOperationEpoch('A',null);claimLocalOwnership('A');});
