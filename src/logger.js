function emit(level, event, fields = {}) {
  const payload = {
    level,
    event,
    timestamp: new Date().toISOString(),
    ...fields
  };

  const line = JSON.stringify(payload);

  if (level === "error") {
    console.error(line);
    return;
  }

  console.log(line);
}

export const logger = {
  info(event, fields = {}) {
    emit("info", event, fields);
  },
  error(event, fields = {}) {
    emit("error", event, fields);
  }
};
