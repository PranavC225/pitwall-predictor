-- Snapshot of actors/f1-model/lineup_2027.csv. Driver numbers are provisional.
-- Update existing seats in place: never delete/reinsert drivers or teams.
DO $$
BEGIN
  IF (SELECT count(*) FROM public.teams WHERE short_name IN ('ALP','AMR','AUD','CAD','FER','HAA','MCL','MER','RB','RBR','WIL')) <> 11
     OR (SELECT count(*) FROM public.drivers WHERE code IN ('COL','GAS','ALO','STR','BOR','HUL','BOT','PER','HAM','LEC','BEA','NOR','PIA','ANT','RUS','LAW','LIN','HAD','VER','ALB','SAI')) <> 21
     OR (SELECT count(*) FROM public.drivers WHERE code IN ('OCO','CAM')) <> 1 THEN
    RAISE EXCEPTION 'Cannot match the 11 teams and 22 existing driver seats for the 2027 line-up';
  END IF;
END $$;

UPDATE public.teams AS t
SET name = v.name, color = v.color
FROM (VALUES
  ('ALP','Alpine','#00A1E8'),
  ('AMR','Aston Martin','#229971'),
  ('AUD','Audi','#F50537'),
  ('CAD','Cadillac','#909090'),
  ('FER','Ferrari','#ED1131'),
  ('HAA','Haas F1 Team','#9C9FA2'),
  ('MCL','McLaren','#F47600'),
  ('MER','Mercedes','#00D7B6'),
  ('RB','Racing Bulls','#6C98FF'),
  ('RBR','Red Bull Racing','#4781D7'),
  ('WIL','Williams','#1868DB')
) AS v(short_name,name,color)
WHERE t.short_name = v.short_name
  AND (t.name,t.color) IS DISTINCT FROM (v.name,v.color);

-- This is a no-op on the current live line-up. On a rebuild it preserves
-- Ocon's driver id and all references, and reproduces Camara's live ratings.
UPDATE public.drivers
SET code = 'CAM', driver_skill = 0.72, experience = 0.05, wet_skill = 0.70
WHERE code = 'OCO';

UPDATE public.drivers AS d
SET name = v.name, number = v.number, team_id = t.id
FROM (VALUES
  ('COL','Franco Colapinto',43,'ALP'),
  ('GAS','Pierre Gasly',10,'ALP'),
  ('ALO','Fernando Alonso',14,'AMR'),
  ('STR','Lance Stroll',18,'AMR'),
  ('BOR','Gabriel Bortoleto',5,'AUD'),
  ('HUL','Nico Hulkenberg',27,'AUD'),
  ('BOT','Valtteri Bottas',77,'CAD'),
  ('PER','Sergio Perez',11,'CAD'),
  ('HAM','Lewis Hamilton',44,'FER'),
  ('LEC','Charles Leclerc',16,'FER'),
  ('BEA','Oliver Bearman',87,'HAA'),
  ('CAM','Rafael Camara',51,'HAA'),
  ('NOR','Lando Norris',1,'MCL'),
  ('PIA','Oscar Piastri',81,'MCL'),
  ('ANT','Kimi Antonelli',12,'MER'),
  ('RUS','George Russell',63,'MER'),
  ('LAW','Liam Lawson',30,'RB'),
  ('LIN','Arvid Lindblad',41,'RB'),
  ('HAD','Isack Hadjar',6,'RBR'),
  ('VER','Max Verstappen',3,'RBR'),
  ('ALB','Alexander Albon',23,'WIL'),
  ('SAI','Carlos Sainz',55,'WIL')
) AS v(code,name,number,short_name)
JOIN public.teams AS t ON t.short_name = v.short_name
WHERE d.code = v.code
  AND (d.name,d.number,d.team_id) IS DISTINCT FROM (v.name,v.number,t.id);
