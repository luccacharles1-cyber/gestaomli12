import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { birthdayRows, type BirthdayClient } from "@/lib/birthdays";
import { todayISO } from "@/lib/format";

const CHUNK = 1000; // limite de linhas por resposta da API

/** Clientes da loja com data de nascimento, do aniversário recente ao mais distante. */
export function useBirthdays(storeId: string) {
  return useQuery({
    queryKey: ["birthdays", storeId, todayISO()],
    queryFn: async () => {
      const all: BirthdayClient[] = [];
      for (let from = 0; ; from += CHUNK) {
        const { data, error } = await supabase
          .from("clients")
          .select("id, name, whatsapp, birth_date, birthday_greeted_on")
          .eq("store_id", storeId)
          .not("birth_date", "is", null)
          .order("id")
          .range(from, from + CHUNK - 1);
        if (error) throw error;
        all.push(...(data as BirthdayClient[]));
        if (data.length < CHUNK) return birthdayRows(all, todayISO());
      }
    },
  });
}
