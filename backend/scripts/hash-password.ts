// Создаёт строку для WEB_ADMINS в backend/.env. Пароль не сохраняется и не выводится.
// Запуск: npm run admin:hash -- <логин>
import readline from 'node:readline/promises';
import { hashPassword } from '../src/web-auth.js';

const login = (process.argv[2] ?? '').trim().toLowerCase();
if (!/^[a-z0-9._-]{2,40}$/.test(login)) {
  console.error('Укажите логин латиницей: npm run admin:hash -- ekaterina');
  process.exit(1);
}
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const password = await rl.question('Пароль (не короче 10 символов): ');
rl.close();
if (password.length < 10) {
  console.error('Пароль слишком короткий.');
  process.exit(1);
}
console.log('\nДобавьте в backend/.env (несколько администраторов — через запятую):');
console.log(`WEB_ADMINS=${login}:${hashPassword(password)}`);
console.log('\nОчистите историю терминала, если пароль был виден на экране.');
