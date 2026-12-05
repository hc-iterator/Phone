import { can } from './dsh-plugins/dsh-task-manage/lib/perm.js';
const task = { owner: 'm1', members: ['w1'], roles: {} };
const show = (x) => JSON.stringify(x).slice(0, 110);
console.log('worker→manage.list :', show(can('w1', 'task_manage.list', task, { identity: 'worker' })));
console.log('worker→board.create:', show(can('w1', 'task_board.create', task, { identity: 'worker' })));
console.log('worker→board.delete:', show(can('w1', 'task_board.delete', task, { identity: 'worker' })));
console.log('pm→round.ahead     :', show(can('m1', 'task_round.ahead', task, { identity: 'manager' })));
