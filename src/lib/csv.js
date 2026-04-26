export function escapeCsvValue(value) {
  if (value === null || value === undefined) {
    return "";
  }

  const stringValue = value instanceof Date ? value.toISOString() : String(value);

  if (/[",\n\r]/.test(stringValue)) {
    return `"${stringValue.replace(/"/g, "\"\"")}"`;
  }

  return stringValue;
}

export function formatCsvRow(values) {
  return `${values.map(escapeCsvValue).join(",")}\n`;
}

export function getOperationType(record) {
  if (record.is_deleted) {
    return "DELETE";
  }

  const createdAt = new Date(record.created_at).getTime();
  const updatedAt = new Date(record.updated_at).getTime();

  return createdAt === updatedAt ? "INSERT" : "UPDATE";
}
