export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (msg, code) => new HttpError(400, msg, code);
export const unauthorized = (msg = 'Inicia sesión para continuar.') => new HttpError(401, msg, 'unauthorized');
export const forbidden = (msg = 'No tienes permiso para hacer esto.') => new HttpError(403, msg, 'forbidden');
export const notFound = (msg = 'No se encontró.') => new HttpError(404, msg, 'not_found');
export const conflict = (msg, code) => new HttpError(409, msg, code);
