const serializeError = (error) => {
    if (!error) return undefined;
    return {
        name: error.name,
        message: error.message,
        code: error.code,
        stack: error.stack
    };
};

export const log = (level, event, fields = {}) => {
    const entry = {
        timestamp: new Date().toISOString(),
        level,
        service: 'chat-api',
        event,
        ...fields
    };
    const output = JSON.stringify(entry);
    if (level === 'error') console.error(output);
    else if (level === 'warn') console.warn(output);
    else console.log(output);
};

export const logError = (event, error, fields = {}) => {
    log('error', event, { ...fields, error: serializeError(error) });
};
