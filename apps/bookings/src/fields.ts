import { defineTableFields } from "./flock/ui";

/** Every field of a service, named once: the Services page's blocks, a service's own page and any page the owner adds read them. */
defineTableFields("services", () => [
  { key: "name", label: "Service", width: "wide" },
  { key: "minutes", label: "Takes", kind: "minutes" },
  { key: "price", label: "Price", kind: "money", align: "end" },
]);
