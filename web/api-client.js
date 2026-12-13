const API_ERROR = 'Не удалось получить данные. Проверьте подключение и попробуйте ещё раз.';

function apiBase() {
  return String(globalThis.window?.METRIX_API_BASE_URL ?? '').replace(/\/+$/, '');
}

function userMessage(status) {
  if (status === 401 || status === 403) return 'Недостаточно прав для просмотра этих данных.';
  if (status === 404) return 'Запрошенные данные не найдены.';
  if (status === 503) return 'Источник данных временно недоступен. Попробуйте позже.';
  return API_ERROR;
}

export async function apiGet(path, options = {}) {
  let response;
  try {
    response = await fetch(`${apiBase()}${path}`, {
      ...options,
      headers: { Accept: 'application/json', ...options.headers },
    });
  } catch {
    throw new Error('Не удалось подключиться к серверу. Проверьте запуск API и попробуйте ещё раз.');
  }

  if (!response.ok) {
    const error = new Error(userMessage(response.status));
    error.status = response.status;
    throw error;
  }

  try {
    return await response.json();
  } catch {
    throw new Error(API_ERROR);
  }
}
