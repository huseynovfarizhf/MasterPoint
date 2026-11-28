export const operatorPermissionPairs = [
  ['registration.view', 'registration.approve'],
  ['complaints.view', 'complaints.block'],
] as const;

export type OperatorPermission = (typeof operatorPermissionPairs)[number][number];

export const operatorPermissions = operatorPermissionPairs.flat();
