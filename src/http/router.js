import { DomainError } from '../domain/errors.js';

function compilePattern(pathPattern) {
  const keys = [];
  const regexSource = pathPattern
    .split(/(:[a-zA-Z0-9_]+)/g)
    .map((part) => {
      if (part.startsWith(':') && part.length > 1) {
        keys.push(part.slice(1));
        return '([^/]+)';
      }
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('');

  return {
    keys,
    regex: new RegExp(`^${regexSource}$`),
  };
}

export class Router {
  #routes = [];

  add(method, pathPattern, handler) {
    if (typeof method !== 'string' || !method.trim()) {
      throw new TypeError('Route method must be a non-empty string');
    }
    if (typeof pathPattern !== 'string' || !pathPattern.startsWith('/')) {
      throw new TypeError('Route pathPattern must start with "/"');
    }
    if (typeof handler !== 'function') {
      throw new TypeError('Route handler must be a function');
    }

    const { keys, regex } = compilePattern(pathPattern);
    this.#routes.push({
      method: method.trim().toUpperCase(),
      pathPattern,
      keys,
      regex,
      handler,
    });
    return this;
  }

  get(pathPattern, handler) {
    return this.add('GET', pathPattern, handler);
  }

  post(pathPattern, handler) {
    return this.add('POST', pathPattern, handler);
  }

  put(pathPattern, handler) {
    return this.add('PUT', pathPattern, handler);
  }

  patch(pathPattern, handler) {
    return this.add('PATCH', pathPattern, handler);
  }

  delete(pathPattern, handler) {
    return this.add('DELETE', pathPattern, handler);
  }

  match(method, pathname) {
    const upperMethod = String(method ?? 'GET').toUpperCase();
    for (const route of this.#routes) {
      if (route.method !== upperMethod) continue;
      const matched = pathname.match(route.regex);
      if (!matched) continue;

      const params = {};
      for (let i = 0; i < route.keys.length; i += 1) {
        try {
          params[route.keys[i]] = decodeURIComponent(matched[i + 1]);
        } catch {
          throw new DomainError('INVALID_PATH', 'The request path is invalid');
        }
      }
      return { handler: route.handler, params };
    }
    return null;
  }
}

