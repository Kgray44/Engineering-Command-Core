// Only an explicit 'all' binding parses as null. Missing, invalid, or empty scopes admit nobody.
export const poolTaskAllowed=(access,id)=>access?.automatic_delivery_tasks===null||
  (Array.isArray(access?.automatic_delivery_tasks)&&access.automatic_delivery_tasks.includes(id));

export const poolTaskScope=access=>access?.automatic_delivery_tasks===null?null:
  JSON.stringify(Array.isArray(access?.automatic_delivery_tasks)?access.automatic_delivery_tasks:[]);
