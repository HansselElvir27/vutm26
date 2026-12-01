-- Add marina_mercante role to users table
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check 
  CHECK (role IN ('admin', 'naviera', 'capitan_puerto', 'aduanas', 'migracion', 'salud', 'senassa', 'oficial_cim', 'marina_mercante'));

-- Ensure assigned_port allows NULL for global roles (admin, naviera, oficial_cim, marina_mercante)
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_assigned_port_check;
ALTER TABLE users ADD CONSTRAINT users_assigned_port_check 
  CHECK (assigned_port IS NULL OR assigned_port IN ('puerto_cortes', 'puerto_roatan', 'puerto_san_lorenzo', 'puerto_castilla', 'puerto_tela', 'puerto_ceiba', 'puerto_omoa'));
