import fs from 'node:fs';
import path from 'node:path';
import { Modal } from '../modules/components/Modal.js';

const src = fs.readFileSync(path.join(__dirname,'../app.js'),'utf8');
const block = src.slice(src.indexOf('function offerCashBackupReview('),src.indexOf('window.exportData = async function'));
const auth = {currentUser:{uid:'first'}};
const warn = jest.fn();
const offer = new Function('Modal','auth','showNotification',block+';return offerCashBackupReview;')(Modal,auth,warn);
const proceed = jest.fn();
const empty = {pettyCash:{movements:[]},pettyCashCoverage:{mode:'local-only'}};
beforeEach(()=>{
    auth.currentUser.uid='first';
    jest.clearAllMocks();
    window.changeTab=jest.fn();
    document.body.innerHTML='';
});
afterEach(()=>{delete window.changeTab;});
test('la copia vacía no se presenta como completa y permite abrir Caja Chica',()=>{
    offer(empty,proceed);
    expect(document.body.textContent).toContain('0 movimientos');
    document.querySelector('[data-button-index="1"]').click();
    expect(window.changeTab).toHaveBeenCalledWith('pettycash');
    expect(proceed).not.toHaveBeenCalled();
});
test('puede conservar una copia parcial sin red',()=>{
    offer(empty,proceed);
    document.querySelector('[data-button-index="0"]').click();
    expect(proceed).toHaveBeenCalledWith(true);
});
test('si cambia la cuenta no se abre la exportación anterior',()=>{
    offer(empty,proceed);
    auth.currentUser.uid='other';
    document.querySelector('[data-button-index="0"]').click();
    expect(proceed).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
});
test('una copia verificada con movimientos mantiene el flujo directo',()=>{
    offer({pettyCash:{movements:[{}]},pettyCashCoverage:{mode:'verified-complete',remoteSynced:true}},proceed);
    expect(proceed).toHaveBeenCalledWith();
    expect(document.querySelector('[data-button-index]')).toBeNull();
});
